import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate this test completely in a temporary SQLite file so ./krikbuzz.db is never modified
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-pred-test-'));
const tmpDb = path.join(tmpDir, 'predictions.test.db');
process.env.DB_PATH = tmpDb;
process.env.AI_PROVIDER = 'disabled';

async function main() {
  const { db, initDatabase } = await import('../server/db.js');
  const {
    bucketForRuns,
    getLeaderboard,
    getMatchRow,
    getUserPredictions,
    scorePrediction,
    simulateDelivery,
    startNewCycle,
    buildScorecard,
  } = await import('../server/engine.js');

  initDatabase();

  const createUser = (name: string, email: string) => {
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, 'salt:hash', ?, 'fan', ?)"
    ).run(id, email, name, new Date().toISOString());
    return id;
  };

  const placePred = (
    matchId: string,
    cycle: number,
    userId: string,
    innings: 1 | 2,
    over: number,
    bucket: '0-5' | '6-10' | '11+'
  ) => {
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO predictions (
        id, match_id, cycle, user_id, innings, over_num, bucket, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    ).run(id, matchId, cycle, userId, innings, over, bucket, new Date().toISOString());
    return id;
  };

  // -------------------------------------------------------------------------
  // 1. Pure unit matrix for buckets & scoring
  // -------------------------------------------------------------------------
  assert.equal(bucketForRuns(0), '0-5');
  assert.equal(bucketForRuns(5), '0-5');
  assert.equal(bucketForRuns(6), '6-10');
  assert.equal(bucketForRuns(10), '6-10');
  assert.equal(bucketForRuns(11), '11+');
  assert.equal(bucketForRuns(36), '11+');

  // Exact = 10
  assert.equal(scorePrediction('0-5', '0-5'), 10);
  assert.equal(scorePrediction('6-10', '6-10'), 10);
  assert.equal(scorePrediction('11+', '11+'), 10);
  // Adjacent = 3
  assert.equal(scorePrediction('0-5', '6-10'), 3);
  assert.equal(scorePrediction('6-10', '0-5'), 3);
  assert.equal(scorePrediction('6-10', '11+'), 3);
  assert.equal(scorePrediction('11+', '6-10'), 3);
  // Non-adjacent = 0
  assert.equal(scorePrediction('0-5', '11+'), 0);
  assert.equal(scorePrediction('11+', '0-5'), 0);
  console.log('[PASS] Pure bucket & scoring matrix (10 / 3 / 0)');

  const uExact = createUser('Exact User', 'exact@test.local');
  const uAdj = createUser('Adjacent User', 'adj@test.local');
  const uMiss = createUser('Miss User', 'miss@test.local');

  // -------------------------------------------------------------------------
  // 2. Full over scoring with extras (wides count toward over total!)
  //    Over 1 of mi-csk: 0, 1, 0, Wd (1), 0, 0, 1 => total 3 runs -> bucket '0-5'
  // -------------------------------------------------------------------------
  placePred('mi-csk', 1, uExact, 1, 1, '0-5');
  placePred('mi-csk', 1, uAdj, 1, 1, '6-10');
  placePred('mi-csk', 1, uMiss, 1, 1, '11+');

  for (const out of ['0', '1', '0', 'Wd', '0', '0', '1'] as const) {
    simulateDelivery('mi-csk', out);
  }

  let lb = getLeaderboard('mi-csk');
  const byId = () => new Map(lb.map((e) => [e.userId, e]));
  assert.equal(byId().get(uExact)?.points, 10);
  assert.equal(byId().get(uExact)?.exactHits, 1);
  assert.equal(byId().get(uAdj)?.points, 3);
  assert.equal(byId().get(uAdj)?.adjacentHits, 1);
  assert.equal(byId().get(uMiss)?.points, 0);
  assert.equal(byId().get(uMiss)?.pendingPredictions, 0);
  console.log('[PASS] Over 1 with wide extra: exact=10, adjacent=3, non-adjacent=0');

  // -------------------------------------------------------------------------
  // 3. Over 2 scoring boundary: 6 runs (1+1+1+1+1+1) -> bucket '6-10'
  //    uExact picks '11+' (adj=3), uAdj picks '6-10' (exact=10), uMiss picks '0-5' (adj=3)
  // -------------------------------------------------------------------------
  placePred('mi-csk', 1, uExact, 1, 2, '11+');
  placePred('mi-csk', 1, uAdj, 1, 2, '6-10');
  placePred('mi-csk', 1, uMiss, 1, 2, '0-5');
  for (let i = 0; i < 6; i++) simulateDelivery('mi-csk', '1');

  lb = getLeaderboard('mi-csk');
  assert.equal(byId().get(uExact)?.points, 13);
  assert.equal(byId().get(uAdj)?.points, 13);
  assert.equal(byId().get(uMiss)?.points, 3);
  console.log('[PASS] Over 2 boundary (6 runs -> 6-10): cumulative scores verified');

  // -------------------------------------------------------------------------
  // 4. Innings 1 -> 2 transition scoring (finish overs 3..6)
  // -------------------------------------------------------------------------
  // Over 3: 6+6+0+0+0+0 = 12 runs -> '11+'
  placePred('mi-csk', 1, uExact, 1, 3, '11+');
  placePred('mi-csk', 1, uAdj, 1, 3, '0-5');
  placePred('mi-csk', 1, uMiss, 1, 3, '6-10');
  for (const out of ['6', '6', '0', '0', '0', '0'] as const) simulateDelivery('mi-csk', out);

  // Overs 4 & 5: all dots (0 runs each)
  for (let i = 0; i < 12; i++) simulateDelivery('mi-csk', '0');

  // Over 6 (final over of Innings 1): 4 runs -> '0-5'
  placePred('mi-csk', 1, uExact, 1, 6, '0-5');
  for (const out of ['4', '0', '0', '0', '0', '0'] as const) simulateDelivery('mi-csk', out);

  const afterInn1 = buildScorecard('mi-csk')!;
  assert.equal(afterInn1.currentInnings, 2, 'match must transition to innings 2 after 6 overs');
  assert.equal(afterInn1.target, 26, 'innings 1 total was 3+6+12+0+0+4 = 25, target = 26');

  const exactPreds = getUserPredictions('mi-csk', uExact);
  const inn1FinalPred = exactPreds.find((p) => p.cycle === 1 && p.innings === 1 && p.over === 6)!;
  assert.equal(inn1FinalPred.status, 'scored');
  assert.equal(inn1FinalPred.actualRuns, 4);
  assert.equal(inn1FinalPred.actualBucket, '0-5');
  assert.equal(inn1FinalPred.points, 10);
  console.log('[PASS] Innings 1 -> Innings 2 transition: final over scored & target=26 exact');

  // -------------------------------------------------------------------------
  // 5. Shortened final over (target chased early in Innings 2 over 1!)
  //    Target is 26: 6+6+6+6+4 = 28 runs in just 5 legal balls -> '11+'
  // -------------------------------------------------------------------------
  placePred('mi-csk', 1, uExact, 2, 1, '11+');
  placePred('mi-csk', 1, uAdj, 2, 1, '6-10');
  placePred('mi-csk', 1, uMiss, 2, 1, '0-5');

  for (const out of ['6', '6', '6', '6', '4'] as const) {
    simulateDelivery('mi-csk', out);
  }

  const afterChase = buildScorecard('mi-csk')!;
  assert.equal(afterChase.status, 'completed', 'match must complete immediately when target chased');
  assert.equal(afterChase.innings[1].overs, '0.5', 'shortened final over ends at 0.5');

  const chaseExact = getUserPredictions('mi-csk', uExact).find((p) => p.cycle === 1 && p.innings === 2 && p.over === 1)!;
  const chaseAdj = getUserPredictions('mi-csk', uAdj).find((p) => p.cycle === 1 && p.innings === 2 && p.over === 1)!;
  const chaseMiss = getUserPredictions('mi-csk', uMiss).find((p) => p.cycle === 1 && p.innings === 2 && p.over === 1)!;
  assert.equal(chaseExact.status, 'scored');
  assert.equal(chaseExact.actualRuns, 28);
  assert.equal(chaseExact.actualBucket, '11+');
  assert.equal(chaseExact.points, 10);
  assert.equal(chaseAdj.points, 3);
  assert.equal(chaseMiss.points, 0);
  console.log('[PASS] Shortened final over (target chased at 0.5): pending predictions resolved (10/3/0)');

  // -------------------------------------------------------------------------
  // 6. Repeated match cycle (cycle 2) + All-out shortened over in Innings 1!
  // -------------------------------------------------------------------------
  const seqBeforeCycle2 = getMatchRow('mi-csk')!.last_seq;
  const cycle2 = startNewCycle('mi-csk');
  assert.equal(cycle2.cycle, 2);
  assert.equal(cycle2.currentInnings, 1);
  assert.equal(cycle2.lastSeq, seqBeforeCycle2, 'seq must not reset across cycles');

  // Same user can place prediction for (innings=1, over=1) again in cycle 2 without UNIQUE violation
  placePred('mi-csk', 2, uExact, 1, 1, '0-5');
  // 6 dots = over 1 ends (0 runs -> 10 pts)
  for (let i = 0; i < 6; i++) simulateDelivery('mi-csk', '0');

  // Over 2 shortened by all-out (4 wickets left? No, 10 wickets: 6 in over 2? Wait max 10 wickets across innings)
  placePred('mi-csk', 2, uExact, 1, 2, '0-5');
  for (let i = 0; i < 6; i++) simulateDelivery('mi-csk', 'W');
  // Over 3 starts and ends after 4th wicket (total 10 wickets in innings 1 at 2.4 overs!)
  placePred('mi-csk', 2, uExact, 1, 3, '0-5');
  for (let i = 0; i < 4; i++) simulateDelivery('mi-csk', 'W');

  const afterAllOut = buildScorecard('mi-csk')!;
  assert.equal(afterAllOut.currentInnings, 2, 'all-out at 2.4 must transition to innings 2');
  assert.equal(afterAllOut.innings[0].wickets, 10);
  assert.equal(afterAllOut.innings[0].overs, '2.4');
  assert.ok(afterAllOut.lastSeq > seqBeforeCycle2, 'seq strictly increased in cycle 2');

  const allOutPred = getUserPredictions('mi-csk', uExact).find((p) => p.cycle === 2 && p.innings === 1 && p.over === 3)!;
  assert.equal(allOutPred.status, 'scored', 'shortened all-out over prediction must be scored');
  assert.equal(allOutPred.actualRuns, 0);
  assert.equal(allOutPred.points, 10);

  // Cycle 1 scores remain preserved alongside cycle 2 scores in leaderboard
  lb = getLeaderboard('mi-csk');
  const exactTotal = byId().get(uExact)!;
  // Cycle 1: 10 (1.1) + 3 (1.2) + 10 (1.3) + 10 (1.6) + 10 (2.1) = 43
  // Cycle 2: 10 (1.1) + 10 (1.2) + 10 (1.3) = 30
  // Grand total = 73
  assert.equal(exactTotal.points, 73);
  assert.equal(exactTotal.pendingPredictions, 0);
  console.log('[PASS] Repeated cycle (cycle 2) + shortened all-out over (2.4): cumulative leaderboard = 73 pts, seq monotonic');

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('\nALL PREDICTION SCORING TESTS PASSED!');
}

main().catch((err) => {
  console.error('[FAIL]', err);
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
  process.exit(1);
});
