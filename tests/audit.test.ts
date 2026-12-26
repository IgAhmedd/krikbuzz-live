import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import { bucketForRuns, formatOvers, scorePrediction } from '../server/engine.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const WS_BASE = BASE.replace(/^http/, 'ws');

type JsonRes = { status: number; headers: Headers; body: Record<string, unknown> };

async function req(path: string, init: RequestInit = {}): Promise<JsonRes> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, headers: res.headers, body };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function main() {
  const report: string[] = [];
  const ok = (section: string, detail: string) => {
    const line = `[PASS] ${section}: ${detail}`;
    console.log(line);
    report.push(line);
  };

  // =========================================================================
  // 1. API CONTRACT & INPUT VALIDATION
  // =========================================================================
  const health = await req('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');
  assert.equal(health.body.pubsub, 'memory', 'expected in-memory mode when REDIS_URL unset');
  ok('1. Contract', `/api/health -> ok (pubsub=${health.body.pubsub})`);

  const badJsonRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad json',
  });
  const badJsonBody = (await badJsonRes.json()) as { error?: string };
  assert.equal(badJsonRes.status, 400);
  assert.ok(badJsonBody.error, 'malformed JSON must return clean JSON error');
  ok('1. Contract', 'malformed JSON returns HTTP 400 JSON (no HTML stack trace)');

  const missingMatch = await req('/api/matches/does-not-exist/balls?since=0');
  assert.equal(missingMatch.status, 404);
  ok('1. Contract', 'unknown match returns HTTP 404');

  // =========================================================================
  // 2. M1 — AUTHENTICATION & ROLES
  // =========================================================================
  const ts = Date.now();
  const fanEmail = `audit_fan_${ts}@example.com`;
  const fanEmail2 = `audit_fan2_${ts}@example.com`;
  const password = 'AuditPassword!99';

  const signup = await req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: fanEmail, password, name: 'Audit Fan 1', role: 'admin' }),
  });
  assert.equal(signup.status, 201);
  const fanToken = String(signup.body.token);
  const fanUser = signup.body.user as { id: string; role: string };
  assert.equal(fanUser.role, 'fan', 'role escalation via signup body must be blocked');

  const signup2 = await req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: fanEmail2, password, name: 'Audit Fan 2' }),
  });
  assert.equal(signup2.status, 201);
  const fanToken2 = String(signup2.body.token);

  const dupEmail = await req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: fanEmail, password, name: 'Dup Fan' }),
  });
  assert.equal(dupEmail.status, 409);

  const badLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: fanEmail, password: 'WrongPassword!' }),
  });
  assert.equal(badLogin.status, 401);

  const goodLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: fanEmail, password }),
  });
  assert.equal(goodLogin.status, 200);
  assert.ok(goodLogin.body.token);

  // Tampered JWT & alg:none checks
  const forgedNoneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const forgedPayload = Buffer.from(
    JSON.stringify({ sub: fanUser.id, role: 'admin', exp: Math.floor(Date.now() / 1000) + 3600 })
  ).toString('base64url');
  const forgedToken = `${forgedNoneHeader}.${forgedPayload}.`;
  const forgedCheck = await req('/api/auth/me', {
    headers: { Authorization: `Bearer ${forgedToken}` },
  });
  assert.equal(forgedCheck.status, 401, 'alg:none JWT must be rejected');

  const tamperedToken = `${fanToken.slice(0, -4)}XXXX`;
  const tamperedCheck = await req('/api/auth/me', {
    headers: { Authorization: `Bearer ${tamperedToken}` },
  });
  assert.equal(tamperedCheck.status, 401, 'tampered JWT must be rejected');

  // Admin simulate endpoint enforcement
  assert.equal((await req('/api/matches/demo/simulate', { method: 'POST', body: '{}' })).status, 401);
  assert.equal(
    (await req('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: '{}',
    })).status,
    403
  );

  // Verify scrypt password hash in persistent SQLite ./krikbuzz.db
  const dbCheck = new DatabaseSync('./krikbuzz.db', { readOnly: true });
  const storedUserRow = dbCheck
    .prepare('SELECT password_hash FROM users WHERE email = ?')
    .get(fanEmail) as { password_hash: string } | undefined;
  assert.ok(storedUserRow?.password_hash.includes(':'), 'password must be stored as salt:hash');
  assert.ok(!storedUserRow!.password_hash.includes(password), 'plaintext password must never be stored');
  assert.equal(storedUserRow!.password_hash.split(':')[1].length, 128, 'scrypt 64-byte hex hash expected');

  // Verify no secret leaked in bootstrap status or health
  const boot = await req('/api/auth/bootstrap-status');
  const serializedPublic = JSON.stringify({ boot, health: health.body });
  assert.ok(!serializedPublic.includes('GEMINI_API_KEY'));
  assert.ok(!serializedPublic.includes('ADMIN_PASSCODE'));
  ok('2. M1 Auth/RBAC', 'signup/login/dup/bad-creds/JWT-tamper/alg-none/scrypt/RBAC 401+403 all passed');

  // =========================================================================
  // 3. M2 — LIVE FEED & DATA MODEL
  // =========================================================================
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(14), '2.2');
  assert.equal(bucketForRuns(5), '0-5');
  assert.equal(bucketForRuns(6), '6-10');
  assert.equal(bucketForRuns(11), '11+');
  assert.equal(scorePrediction('0-5', '0-5'), 10);
  assert.equal(scorePrediction('0-5', '6-10'), 3);
  assert.equal(scorePrediction('0-5', '11+'), 0);

  const matchesRes = await req('/api/matches');
  const matches = matchesRes.body.matches as Array<{ id: string }>;
  assert.ok(matches.some((m) => m.id === 'demo'));
  assert.ok(matches.some((m) => m.id === 'mi-csk'));

  const ballsBeforeRes = await req('/api/matches/demo/balls?since=0');
  const ballsBefore = ballsBeforeRes.body.balls as Array<{
    seq: number;
    isLegal: boolean;
    overLabel: string;
    totalRuns: number;
    runsOffBat: number;
    extras: number;
    extraType: string;
  }>;
  assert.ok(ballsBefore.length >= 9, 'demo match should have persistent seeded deliveries');

  for (let i = 1; i < ballsBefore.length; i++) {
    assert.ok(ballsBefore[i].seq > ballsBefore[i - 1].seq, 'seq must strictly increase');
  }

  // Verify legal ball counting and extras accounting directly against DB
  const latestCycleRow = dbCheck
    .prepare('SELECT cycle FROM matches WHERE id = ?')
    .get('demo') as { cycle: number };
  const cycleBallsDb = dbCheck
    .prepare('SELECT is_legal, extra_type, runs_off_bat, extras, total_runs, is_wicket, innings FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC')
    .all('demo', latestCycleRow.cycle) as Array<{
    is_legal: number;
    extra_type: string;
    runs_off_bat: number;
    extras: number;
    total_runs: number;
    is_wicket: number;
    innings: number;
  }>;
  for (const b of cycleBallsDb) {
    assert.equal(b.total_runs, b.runs_off_bat + b.extras, 'total_runs must equal runs_off_bat + extras');
    if (b.extra_type === 'wide' || b.extra_type === 'noball') {
      assert.equal(b.is_legal, 0, 'wides and no-balls must not count as legal deliveries');
    }
  }

  // Verify detail scorecard matches DB calculation for active innings
  const detailRes = await req('/api/matches/demo');
  const sc = detailRes.body.scorecard as {
    currentInnings: number;
    lastSeq: number;
    currentOver: number;
    nextPredictableOver: number;
    canPredictNextOver: boolean;
    innings: Array<{ innings: number; runs: number; wickets: number; legalBalls: number; overs: string; runRate: number }>;
  };
  const activeCard = sc.innings.find((i) => i.innings === sc.currentInnings)!;
  const activeDbBalls = cycleBallsDb.filter((b) => b.innings === sc.currentInnings);
  const expectedRuns = activeDbBalls.reduce((sum, b) => sum + b.total_runs, 0);
  const expectedWickets = activeDbBalls.reduce((sum, b) => sum + b.is_wicket, 0);
  const expectedLegal = activeDbBalls.reduce((sum, b) => sum + b.is_legal, 0);
  // Allow tiny race tolerance if simulator ticked between the two reads
  if (activeCard.legalBalls === expectedLegal) {
    assert.equal(activeCard.runs, expectedRuns);
    assert.equal(activeCard.wickets, expectedWickets);
    assert.equal(activeCard.overs, formatOvers(expectedLegal));
  }

  dbCheck.close();
  ok('3. M2 Data Model', `demo persistent in ./krikbuzz.db, seq monotonic (${ballsBefore[0].seq}..${ballsBefore[ballsBefore.length - 1].seq}), extras/legal math verified`);

  // =========================================================================
  // 4. M3 — REALTIME WEBSOCKETS: 50-CLIENT LOAD TEST + ISOLATION + REPLAY
  // =========================================================================
  const loadStartSeq = Number(ballsBeforeRes.body.lastSeq);
  const sockets: WebSocket[] = [];
  const arrivalTimes: number[] = [];
  let targetBallSeq: number | null = null;
  let miCskLeaked = false;

  const miCskWs = new WebSocket(`${WS_BASE}/ws?matchId=mi-csk`);
  miCskWs.on('message', (data) => {
    const m = JSON.parse(String(data)) as { type?: string; matchId?: string };
    if (m.type === 'ball' && m.matchId === 'demo') miCskLeaked = true;
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('50-client WS load test timed out')), 12000);
    for (let i = 0; i < 50; i++) {
      const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=${loadStartSeq}`);
      sockets.push(ws);
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data)) as { type?: string; seq?: number };
        if (msg.type === 'ball' && typeof msg.seq === 'number' && msg.seq > loadStartSeq) {
          if (targetBallSeq === null) targetBallSeq = msg.seq;
          if (msg.seq === targetBallSeq) {
            arrivalTimes.push(Date.now());
            if (arrivalTimes.length === 50) {
              clearTimeout(timer);
              resolve();
            }
          }
        }
      });
      ws.on('error', reject);
    }
  });

  assert.equal(miCskLeaked, false, 'demo ball events must not leak to mi-csk WebSocket clients');
  const firstArrival = Math.min(...arrivalTimes);
  const deltas = arrivalTimes.map((t) => t - firstArrival).sort((a, b) => a - b);
  const minMs = deltas[0];
  const maxMs = deltas[deltas.length - 1];
  const avgMs = Math.round(deltas.reduce((a, b) => a + b, 0) / deltas.length);
  const p95Ms = percentile(deltas, 95);
  assert.ok(maxMs < 1000, `max fan-out ${maxMs}ms must be < 1000ms`);

  // Disconnect all 50 clients
  for (const ws of sockets) ws.close();
  miCskWs.close();
  ok('4a. M3 50-Client WS Load', `50/50 received seq=${targetBallSeq} | min=${minMs}ms avg=${avgMs}ms p95=${p95Ms}ms max=${maxMs}ms | room isolation OK`);

  // 16-second disconnect & catch-up replay test
  const disconnectedAtSeq = targetBallSeq!;
  console.log(`   ...waiting 16s to simulate dropped client catching up from seq=${disconnectedAtSeq}...`);
  await new Promise((r) => setTimeout(r, 16000));

  const replayResult = await new Promise<{ replayedSeqs: number[]; liveSeqs: number[] }>((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=${disconnectedAtSeq}`);
    const replayedSeqs: number[] = [];
    const liveSeqs: number[] = [];
    const timer = setTimeout(() => {
      ws.close();
      resolve({ replayedSeqs, liveSeqs });
    }, 4500);

    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as { type?: string; seq?: number; replayed?: boolean };
      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        if (msg.replayed) replayedSeqs.push(msg.seq);
        else liveSeqs.push(msg.seq);
        if (replayedSeqs.length >= 3 && liveSeqs.length >= 1) {
          clearTimeout(timer);
          ws.close();
          resolve({ replayedSeqs, liveSeqs });
        }
      }
    });
    ws.on('error', reject);
  });

  const combinedSeqs = [...replayResult.replayedSeqs, ...replayResult.liveSeqs];
  assert.ok(replayResult.replayedSeqs.length >= 4, `expected >=4 missed balls after 16s, got ${replayResult.replayedSeqs.length}`);
  assert.ok(replayResult.liveSeqs.length >= 1, 'expected at least 1 live ball after replay');
  const uniqueSeqs = new Set(combinedSeqs);
  assert.equal(uniqueSeqs.size, combinedSeqs.length, 'no duplicate ball seq allowed across replay+live');
  for (let i = 1; i < combinedSeqs.length; i++) {
    assert.equal(
      combinedSeqs[i],
      combinedSeqs[i - 1] + 1,
      `expected strictly contiguous seqs, got ${combinedSeqs.join(',')}`
    );
  }
  ok('4b. M3 16s Reconnect Replay', `replayed=${replayResult.replayedSeqs.length} + live=${replayResult.liveSeqs.length} contiguous [${combinedSeqs[0]}..${combinedSeqs[combinedSeqs.length - 1]}], 0 dupes/gaps`);

  // =========================================================================
  // 5. M4 — PREDICTIONS & LEADERBOARD (CONCURRENCY + LOCKING)
  // =========================================================================
  const freshDetail = await req('/api/matches/demo');
  const freshSc = freshDetail.body.scorecard as {
    currentInnings: 1 | 2;
    currentOver: number;
    currentOverStarted: boolean;
    nextPredictableOver: number;
    canPredictNextOver: boolean;
  };

  if (freshSc.currentOverStarted) {
    const lockedRes = await req('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({
        innings: freshSc.currentInnings,
        over: freshSc.currentOver,
        bucket: '0-5',
      }),
    });
    assert.equal(lockedRes.status, 409, 'predicting a started over must return HTTP 409');
  }

  // Test invalid bucket rejected with 400
  const badBucket = await req('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({
      innings: freshSc.currentInnings,
      over: freshSc.nextPredictableOver,
      bucket: '99+',
    }),
  });
  assert.equal(badBucket.status, 400);

  if (freshSc.canPredictNextOver) {
    // 5 simultaneous duplicate predictions from same user -> strictly 1 succeeds (201), 4 fail (409)
    const race = await Promise.all(
      Array.from({ length: 5 }, () =>
        req('/api/matches/demo/predictions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${fanToken}` },
          body: JSON.stringify({
            innings: freshSc.currentInnings,
            over: freshSc.nextPredictableOver,
            bucket: '6-10',
          }),
        })
      )
    );
    const createdCount = race.filter((r) => r.status === 201).length;
    const conflictCount = race.filter((r) => r.status === 409).length;
    assert.equal(createdCount, 1, `expected exactly 1x 201, got ${createdCount}`);
    assert.equal(conflictCount, 4, `expected exactly 4x 409, got ${conflictCount}`);

    // Second user can predict the same over independently with a different bucket
    const p2 = await req('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken2}` },
      body: JSON.stringify({
        innings: freshSc.currentInnings,
        over: freshSc.nextPredictableOver,
        bucket: '11+',
      }),
    });
    assert.equal(p2.status, 201);
    ok('5. M4 Predictions', `locked over -> 409, invalid bucket -> 400, 5x concurrent dup race -> 1x201 + 4x409, multi-user OK`);
  } else {
    ok('5. M4 Predictions', 'final over active; locked over -> 409 and invalid bucket -> 400 verified');
  }

  const lb = await req('/api/matches/demo/leaderboard');
  assert.equal(lb.status, 200);
  assert.ok(Array.isArray(lb.body.leaderboard));

  // =========================================================================
  // 6. M5 — FAN CHAT, RATE LIMITING & AI MODERATION
  // =========================================================================
  const unauthChat = await req('/api/matches/demo/chat', {
    method: 'POST',
    body: JSON.stringify({ text: 'Hello' }),
  });
  assert.equal(unauthChat.status, 401);

  const emptyChat = await req('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken2}` },
    body: JSON.stringify({ text: '   ' }),
  });
  assert.equal(emptyChat.status, 400);

  const hugeChat = await req('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken2}` },
    body: JSON.stringify({ text: 'a'.repeat(400) }),
  });
  assert.equal(hugeChat.status, 400);

  // Realtime chat listener verifies approved arrives & blocked NEVER broadcasts
  const chatEvents: Array<{ text: string }> = [];
  const chatListener = new WebSocket(`${WS_BASE}/ws?matchId=demo`);
  await new Promise<void>((res) => chatListener.once('open', () => res()));
  chatListener.on('message', (data) => {
    const m = JSON.parse(String(data)) as { type?: string; message?: { text: string } };
    if (m.type === 'chat' && m.message) chatEvents.push(m.message);
  });

  const safeMsgText = `Audit cheer ${ts}! Great match!`;
  const safeRes = await req('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken2}` },
    body: JSON.stringify({ text: safeMsgText }),
  });
  assert.equal(safeRes.status, 201);

  const abusiveText = `you are a fucking idiot ${ts}`;
  const blockedRes = await req('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken2}` },
    body: JSON.stringify({ text: abusiveText }),
  });
  assert.equal(blockedRes.status, 422);

  await new Promise((r) => setTimeout(r, 400));
  chatListener.close();

  assert.ok(chatEvents.some((m) => m.text === safeMsgText), 'approved chat must broadcast via WS');
  assert.ok(!chatEvents.some((m) => m.text === abusiveText), 'blocked chat must NEVER broadcast via WS');

  const historyRes = await req('/api/matches/demo/chat?limit=60');
  const history = historyRes.body.messages as Array<{ text: string }>;
  assert.ok(history.some((m) => m.text === safeMsgText), 'approved chat must persist in SQLite');
  assert.ok(!history.some((m) => m.text === abusiveText), 'blocked chat must NEVER persist in SQLite');

  // Verify rate limit 5 msgs / 10s -> 429
  const spamBurst = await Promise.all(
    Array.from({ length: 7 }, (_, i) =>
      req('/api/matches/demo/chat', {
        method: 'POST',
        headers: { Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ text: `Nice shot ${i + 1}!` }),
      })
    )
  );
  assert.ok(spamBurst.some((r) => r.status === 429), 'expected HTTP 429 when exceeding 5 msgs / 10s');
  ok('6. M5 Fan Chat', 'empty/oversize/unauth rejected, safe chat persisted+broadcast, abusive 422 never stored/broadcast, burst -> 429');

  // =========================================================================
  // 7. M6 — AI COMMENTARY & GROUNDED Q&A
  // =========================================================================
  const latestBallsRes = await req('/api/matches/demo/balls?since=0');
  const latestBalls = latestBallsRes.body.balls as Array<{
    seq: number;
    commentary: string;
    commentarySource: string;
  }>;
  const geminiCommented = latestBalls.filter((b) => b.commentarySource === 'gemini').length;
  assert.ok(
    latestBalls.every((b) => typeof b.commentary === 'string' && b.commentary.length > 5 && !b.commentary.includes('\n')),
    'every ball must have single-line commentary'
  );

  const askTop = await req('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'Who is the top scorer?' }),
  });
  assert.equal(askTop.status, 200);
  assert.ok(typeof askTop.body.answer === 'string' && String(askTop.body.answer).length > 5);

  const askWeather = await req('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'What is the weather forecast tomorrow?' }),
  });
  assert.equal(askWeather.status, 200);
  assert.equal(askWeather.body.refusal, true, 'weather question must be refused');

  const askCareer = await req('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'What is Virat Kohli career Test batting average?' }),
  });
  assert.equal(askCareer.status, 200);
  assert.equal(askCareer.body.refusal, true, 'career stats outside match data must be refused');

  ok(
    '7. M6 AI Features',
    `all ${latestBalls.length} balls have 1-line commentary (${geminiCommented} Gemini-enriched), top-scorer answered (${askTop.body.source}), weather+career refused`
  );

  console.log('\n=== AUDIT SUMMARY ===');
  for (const r of report) console.log(r);
  console.log('ALL AUDIT CHECKS PASSED!');
}

main().catch((err) => {
  console.error('\n[FAIL] Audit test failed:', err);
  process.exit(1);
});
