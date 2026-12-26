import assert from 'node:assert/strict';
import http from 'node:http';
import type { BallEvent, MatchScorecard } from '../shared/types.js';
import {
  __resetAiCircuitBreakersForTests,
  checkLocalAbuseFilter,
  generateBallCommentaryBatch,
  getAiPublicStatus,
  moderateChatMessage,
} from '../server/ai.js';

function makeBall(seq: number, overLabel: string, runsOffBat: number): BallEvent {
  return {
    id: seq,
    matchId: 'demo',
    cycle: 1,
    seq,
    innings: 1,
    over: 1,
    ballInOver: seq,
    overLabel,
    battingTeam: 'India',
    bowlingTeam: 'Australia',
    batter: 'R. Sharma',
    nonStriker: 'V. Kohli',
    bowler: 'M. Starc',
    runsOffBat,
    extras: 0,
    extraType: 'none',
    totalRuns: runsOffBat,
    isLegal: true,
    isWicket: false,
    wicketKind: null,
    dismissedBatter: null,
    fielder: null,
    shortLabel: String(runsOffBat),
    commentary: 'placeholder',
    commentarySource: 'pending',
    createdAt: new Date().toISOString(),
  };
}

const fakeScorecard: MatchScorecard = {
  matchId: 'demo',
  cycle: 1,
  lastSeq: 2,
  status: 'live',
  currentInnings: 1,
  oversPerInnings: 6,
  target: null,
  requiredRuns: null,
  requiredBalls: null,
  requiredRunRate: null,
  resultText: null,
  currentOver: 1,
  currentOverLegalBalls: 2,
  currentOverStarted: true,
  nextPredictableOver: 2,
  canPredictNextOver: true,
  recentBalls: [],
  innings: [
    {
      innings: 1,
      battingTeam: 'India',
      bowlingTeam: 'Australia',
      runs: 10,
      wickets: 0,
      legalBalls: 2,
      overs: '0.2',
      runRate: 30,
      extras: 0,
      fours: 1,
      sixes: 1,
      batters: [],
      bowlers: [],
      fallOfWickets: [],
      overSummaries: [],
      isComplete: false,
    },
  ],
  partnershipRuns: 10,
  partnershipBalls: 2,
  updatedAt: new Date().toISOString(),
};

async function main() {
  // -------------------------------------------------------------------------
  // 1. Local keyword-based fallback moderation (explicitly tested separately)
  // -------------------------------------------------------------------------
  const savedEnv = { ...process.env };
  process.env.AI_PROVIDER = 'disabled';
  __resetAiCircuitBreakersForTests();

  const localProfanity = checkLocalAbuseFilter('you are a fucking idiot');
  assert.equal(localProfanity.allowed, false);
  const localSpam = checkLocalAbuseFilter('aaaaaaaaaaaaaaaaaaaa');
  assert.equal(localSpam.allowed, false);
  const localClean = checkLocalAbuseFilter('What a cover drive from Kohli!');
  assert.equal(localClean.allowed, true);
  // Subtle insult that does NOT hit local keyword filter (used next to verify LLM path separately)
  const subtleToxic = 'Nobody wants people like your community watching cricket here, leave forever.';
  assert.equal(checkLocalAbuseFilter(subtleToxic).allowed, true, 'subtle toxicity should bypass local regex');

  const disabledMod = await moderateChatMessage(subtleToxic);
  assert.equal(disabledMod.source, 'filter');
  assert.equal(disabledMod.allowed, true, 'when AI is disabled, local fallback cannot catch subtle toxicity');
  console.log('[PASS] 1. Local keyword fallback moderation verified separately (source=filter)');

  // -------------------------------------------------------------------------
  // 2. Genuine LLM-based moderation + multi-provider failover + batching
  //    Using a local OpenAI-compatible protocol test server (NOT claimed as live upstream!)
  // -------------------------------------------------------------------------
  let groqCalls = 0;
  let openRouterCalls = 0;
  let groqReturn429 = false;

  const mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const parsed = JSON.parse(raw || '{}') as { messages?: Array<{ content?: string }> };
      const userText = parsed.messages?.[1]?.content ?? '';

      if (req.url === '/groq/v1/chat/completions') {
        groqCalls += 1;
        if (groqReturn429) {
          res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '120' });
          res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
          return;
        }
        // Subtle toxicity detection
        if (userText.includes('Nobody wants people like your community')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      allowed: false,
                      reason: 'Contains exclusionary harassment.',
                    }),
                  },
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ allowed: true, reason: '' }),
                },
              },
            ],
          })
        );
        return;
      }

      if (req.url === '/openrouter/v1/chat/completions') {
        openRouterCalls += 1;
        if (userText.includes('"deliveries"')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      items: [
                        { seq: 1, commentary: '0.1 — Sharma drives Starc for four runs!' },
                        { seq: 2, commentary: '0.2 — Sharma launches Starc for six runs!' },
                      ],
                    }),
                  },
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ allowed: true, reason: '' }),
                },
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = mockServer.address() as { port: number };

  process.env.AI_PROVIDER = 'auto';
  process.env.AI_FALLBACK_ORDER = 'groq,openrouter';
  process.env.AI_COMMENTARY_MIN_INTERVAL_MS = '0';
  process.env.GROQ_API_KEY = 'test-groq-key-not-real';
  process.env.GROQ_API_URL = `http://127.0.0.1:${addr.port}/groq/v1/chat/completions`;
  process.env.OPENROUTER_API_KEY = 'test-openrouter-key-not-real';
  process.env.OPENROUTER_API_URL = `http://127.0.0.1:${addr.port}/openrouter/v1/chat/completions`;
  __resetAiCircuitBreakersForTests();

  const llmBlocked = await moderateChatMessage(subtleToxic);
  assert.equal(llmBlocked.source, 'groq', 'subtle toxicity must be adjudicated by LLM provider');
  assert.equal(llmBlocked.allowed, false);

  const llmAllowed = await moderateChatMessage('Go India! Friendly banter only.');
  assert.equal(llmAllowed.source, 'groq');
  assert.equal(llmAllowed.allowed, true);
  console.log('[PASS] 2. LLM moderation protocol verified separately from regex filter (mock OpenAI-compatible endpoint)');

  // -------------------------------------------------------------------------
  // 3. Circuit breaker on 429 + automatic failover + bounded batch commentary
  // -------------------------------------------------------------------------
  groqReturn429 = true;
  const groqCallsBefore = groqCalls;
  const batchRes = await generateBallCommentaryBatch([
    { ball: makeBall(1, '0.1', 4), scorecard: fakeScorecard },
    { ball: makeBall(2, '0.2', 6), scorecard: fakeScorecard },
  ]);
  assert.equal(groqCalls, groqCallsBefore + 1, 'groq tried once then tripped circuit breaker');
  assert.equal(openRouterCalls, 1, 'openrouter picked up the batched request via failover');
  assert.equal(batchRes.length, 2);
  assert.equal(batchRes[0].source, 'openrouter');
  assert.equal(batchRes[1].source, 'openrouter');
  assert.ok(batchRes[0].text.includes('four'));

  const statusAfter429 = getAiPublicStatus();
  assert.equal(statusAfter429.providers.groq.circuitOpen, true);
  assert.equal(statusAfter429.providers.groq.lastErrorKind, 'quota');
  // Ensure NO secrets appear anywhere in public status JSON
  const statusStr = JSON.stringify(statusAfter429);
  assert.ok(!statusStr.includes('test-groq-key'));
  assert.ok(!statusStr.includes('test-openrouter-key'));

  // Subsequent request should skip open groq circuit immediately
  const groqCallsAfterOpen = groqCalls;
  await moderateChatMessage('Great bowling!');
  assert.equal(groqCalls, groqCallsAfterOpen, 'open circuit must short-circuit without hitting groq again');
  console.log('[PASS] 3. Multi-provider 429 circuit breaker, failover (groq -> openrouter), batch commentary, & secret-free status verified');

  mockServer.close();

  // -------------------------------------------------------------------------
  // 4. Honest live upstream probe of configured provider(s)
  // -------------------------------------------------------------------------
  process.env = { ...savedEnv };
  __resetAiCircuitBreakersForTests();

  const liveStatus = getAiPublicStatus();
  console.log('\n--- LIVE UPSTREAM AI PROBE ---');
  console.log(`Configured mode: ${liveStatus.mode}`);
  console.log(`Keys configured: gemini=${liveStatus.providers.gemini.configured}, groq=${liveStatus.providers.groq.configured}, openrouter=${liveStatus.providers.openrouter.configured}`);

  if (liveStatus.activeProviders.length === 0) {
    console.log('[NOT TESTED] No live AI API key configured in current process environment.');
  } else {
    const liveMod = await moderateChatMessage('Awesome six! Come on India!');
    const afterProbe = getAiPublicStatus();
    if (liveMod.source !== 'filter') {
      console.log(`[PASS] LIVE LLM moderation succeeded via ${liveMod.source} (allowed=${liveMod.allowed})`);
    } else {
      console.log(
        `[BLOCKED BY UPSTREAM] Live moderation fell back to local filter; provider error kinds: ` +
          `gemini=${afterProbe.providers.gemini.lastErrorKind} (cooldown=${afterProbe.providers.gemini.cooldownRemainingSec}s), ` +
          `groq=${afterProbe.providers.groq.lastErrorKind}, openrouter=${afterProbe.providers.openrouter.lastErrorKind}`
      );
    }
  }
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
