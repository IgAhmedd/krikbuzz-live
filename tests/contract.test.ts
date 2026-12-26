import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { bucketForRuns, formatOvers, scorePrediction } from '../server/engine.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const WS_BASE = BASE.replace(/^http/, 'ws');

async function jsonReq(path: string, init: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

async function runUnitTests() {
  console.log('1) Running cricket scoring & prediction unit tests...');
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(14), '2.2');

  assert.equal(bucketForRuns(0), '0-5');
  assert.equal(bucketForRuns(5), '0-5');
  assert.equal(bucketForRuns(6), '6-10');
  assert.equal(bucketForRuns(10), '6-10');
  assert.equal(bucketForRuns(11), '11+');
  assert.equal(bucketForRuns(24), '11+');

  assert.equal(scorePrediction('0-5', '0-5'), 10);
  assert.equal(scorePrediction('6-10', '6-10'), 10);
  assert.equal(scorePrediction('11+', '11+'), 10);
  assert.equal(scorePrediction('0-5', '6-10'), 3);
  assert.equal(scorePrediction('6-10', '11+'), 3);
  assert.equal(scorePrediction('0-5', '11+'), 0);
  assert.equal(scorePrediction('11+', '0-5'), 0);
  console.log('   OK');
}

async function runContractTests() {
  console.log('2) Testing /api/health & /api/matches...');
  const health = await jsonReq('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');

  const matches = await jsonReq('/api/matches');
  assert.equal(matches.status, 200);
  const matchList = matches.body.matches as Array<{ id: string }>;
  assert.ok(matchList.some((m) => m.id === 'demo'), 'demo match must exist');

  console.log('3) Testing /api/auth signup, login & server-side RBAC...');
  const suffix = Date.now();
  const email = `fan_${suffix}@example.com`;
  const signup = await jsonReq('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'Password123!', name: 'Test Fan', role: 'admin' }),
  });
  assert.equal(signup.status, 201);
  const fanToken = String(signup.body.token);
  const user = signup.body.user as { role: string };
  assert.equal(user.role, 'fan', 'signup must ignore client-supplied role and enforce fan');

  const login = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'Password123!' }),
  });
  assert.equal(login.status, 200);
  assert.ok(login.body.token);

  // Admin-only simulate must reject fan with 403 and unauthenticated with 401
  const simUnauth = await jsonReq('/api/matches/demo/simulate', { method: 'POST', body: '{}' });
  assert.equal(simUnauth.status, 401);

  const simFan = await jsonReq('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: '{}',
  });
  assert.equal(simFan.status, 403);

  console.log('4) Testing ball replay endpoint & WebSocket since=<seq> catch-up...');
  const allBallsRes = await jsonReq('/api/matches/demo/balls?since=0');
  assert.equal(allBallsRes.status, 200);
  const allBalls = allBallsRes.body.balls as Array<{ seq: number }>;
  assert.ok(allBalls.length >= 3, 'demo match should have initial balls');
  const sinceSeq = Math.max(0, allBalls[allBalls.length - 1].seq - 3);

  const replayedSeqs = await new Promise<number[]>((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=${sinceSeq}`);
    const received: number[] = [];
    const timer = setTimeout(() => {
      ws.close();
      resolve(received);
    }, 1500);

    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as { type?: string; seq?: number };
      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        received.push(msg.seq);
        if (received.length >= 3) {
          clearTimeout(timer);
          ws.close();
          resolve(received);
        }
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  assert.ok(replayedSeqs.length >= 3, 'expected at least 3 replayed balls');
  for (let i = 1; i < replayedSeqs.length; i++) {
    assert.ok(replayedSeqs[i] > replayedSeqs[i - 1], 'replayed seq must strictly increase');
  }

  console.log('5) Testing prediction locking, double-prediction rejection & leaderboard...');
  const detail = await jsonReq('/api/matches/demo');
  const sc = detail.body.scorecard as {
    currentInnings: number;
    nextPredictableOver: number;
    canPredictNextOver: boolean;
  };
  if (sc.canPredictNextOver) {
    const p1 = await jsonReq('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: sc.currentInnings, over: sc.nextPredictableOver, bucket: '6-10' }),
    });
    assert.equal(p1.status, 201);

    const dup = await jsonReq('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: sc.currentInnings, over: sc.nextPredictableOver, bucket: '11+' }),
    });
    assert.equal(dup.status, 409, 'duplicate prediction must return 409');
  }

  const lb = await jsonReq('/api/matches/demo/leaderboard');
  assert.equal(lb.status, 200);
  assert.ok(Array.isArray(lb.body.leaderboard));

  console.log('6) Testing chat moderation (HTTP 422) & rate limiting (HTTP 429)...');
  const blocked = await jsonReq('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ text: 'you are a fucking idiot' }),
  });
  assert.equal(blocked.status, 422, 'abusive chat must return HTTP 422');

  const burstResults = await Promise.all(
    Array.from({ length: 7 }, (_, i) =>
      jsonReq('/api/matches/demo/chat', {
        method: 'POST',
        headers: { Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ text: `Go team! Cheer #${i + 1}` }),
      })
    )
  );
  const got429 = burstResults.some((r) => r.status === 429);
  assert.equal(got429, true, 'more than 5 chat messages within 10s must return HTTP 429');

  console.log('7) Testing grounded Ask the Match...');
  const ask = await jsonReq('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'Who is the top scorer?' }),
  });
  assert.equal(ask.status, 200);
  assert.ok(typeof ask.body.answer === 'string' && String(ask.body.answer).length > 5);

  console.log('8) Testing 50 concurrent WebSocket clients fan-out...');
  const sockets: WebSocket[] = [];
  const startSeq = Number(allBallsRes.body.lastSeq);
  const firstBallTimes: number[] = [];
  let opened = 0;

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('50-client WS test timed out')), 10000);
    for (let i = 0; i < 50; i++) {
      const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=${startSeq}`);
      sockets.push(ws);
      ws.on('open', () => {
        opened += 1;
      });
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data)) as { type?: string; seq?: number };
        if (msg.type === 'ball' && typeof msg.seq === 'number' && msg.seq > startSeq) {
          firstBallTimes.push(Date.now());
          if (firstBallTimes.length >= 50) {
            clearTimeout(timeout);
            resolve();
          }
        }
      });
      ws.on('error', reject);
    }
  });

  const spreadMs = Math.max(...firstBallTimes) - Math.min(...firstBallTimes);
  console.log(`   50 clients opened (${opened}), fan-out spread: ${spreadMs}ms`);
  assert.ok(spreadMs < 1000, `50-client fan-out spread ${spreadMs}ms must be < 1000ms`);
  for (const ws of sockets) ws.close();

  console.log('All unit and contract tests passed!');
}

runUnitTests()
  .then(runContractTests)
  .catch((err) => {
    console.error('Test failed:', err);
    process.exit(1);
  });
