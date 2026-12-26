import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const WS_BASE = BASE.replace(/^http/, 'ws');
const DURATION_MS = Number(process.env.LOAD_TEST_DURATION_MS || 300_000); // default: 5 minutes
const CLIENT_COUNT = Number(process.env.LOAD_TEST_CLIENTS || 50);

interface ClientTracker {
  id: number;
  ws: WebSocket | null;
  receivedSeqs: Set<number>;
  duplicateCount: number;
  outOfOrderCount: number;
  lastSeq: number;
  connectedOnce: boolean;
  disconnectedForReplay: boolean;
  replayedCount: number;
  reconnectGapCount: number;
  reconnectDupCount: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function main() {
  const healthRes = await fetch(`${BASE}/api/health`);
  const health = (await healthRes.json()) as { status: string; pubsub: string };
  assert.equal(health.status, 'ok', 'server must be healthy before load test');

  const initRes = await fetch(`${BASE}/api/matches/demo/balls?since=0`);
  const initData = (await initRes.json()) as { lastSeq: number };
  const startSeq = Number(initData.lastSeq);

  console.log(
    `Starting ${Math.round(DURATION_MS / 1000)}s continuous WebSocket load test: ${CLIENT_COUNT} clients from seq > ${startSeq} (pubsub=${health.pubsub})`
  );

  const trackers: ClientTracker[] = [];
  const ballFirstSeen = new Map<number, number>();
  const ballArrivals = new Map<number, Map<number, number>>(); // seq -> clientId -> ts
  const allBallLatencies: number[] = [];
  let overOneSecondCount = 0;
  const startedAt = Date.now();
  let stopped = false;

  const connectClient = (t: ClientTracker, sinceSeq: number, isReconnect = false) => {
    const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=${sinceSeq}`);
    t.ws = ws;
    const preReconnectSeq = sinceSeq;
    const reconnectSeen = new Set<number>();

    ws.on('open', () => {
      t.connectedOnce = true;
    });

    ws.on('message', (data) => {
      if (stopped) return;
      const msg = JSON.parse(String(data)) as {
        type?: string;
        seq?: number;
        replayed?: boolean;
      };
      if (msg.type !== 'ball' || typeof msg.seq !== 'number') return;
      const seq = msg.seq;
      const now = Date.now();

      if (isReconnect && seq > preReconnectSeq) {
        if (msg.replayed) t.replayedCount += 1;
        if (reconnectSeen.has(seq)) {
          t.reconnectDupCount += 1;
        } else {
          reconnectSeen.add(seq);
        }
      }

      if (t.receivedSeqs.has(seq)) {
        t.duplicateCount += 1;
        return;
      }

      if (t.lastSeq > 0 && seq <= t.lastSeq) {
        t.outOfOrderCount += 1;
      } else {
        t.lastSeq = seq;
      }
      t.receivedSeqs.add(seq);

      // Only measure live fan-out latency for non-replayed frames
      if (!msg.replayed && seq > startSeq) {
        if (!ballFirstSeen.has(seq)) {
          ballFirstSeen.set(seq, now);
          ballArrivals.set(seq, new Map());
        }
        const map = ballArrivals.get(seq)!;
        map.set(t.id, now);
        const delta = now - ballFirstSeen.get(seq)!;
        allBallLatencies.push(delta);
        if (delta > 1000) overOneSecondCount += 1;
      }
    });

    ws.on('error', () => {
      // Keep running; tracked by missing message assertions
    });
  };

  for (let i = 0; i < CLIENT_COUNT; i++) {
    const t: ClientTracker = {
      id: i,
      ws: null,
      receivedSeqs: new Set(),
      duplicateCount: 0,
      outOfOrderCount: 0,
      lastSeq: startSeq,
      connectedOnce: false,
      disconnectedForReplay: false,
      replayedCount: 0,
      reconnectGapCount: 0,
      reconnectDupCount: 0,
    };
    trackers.push(t);
    connectClient(t, startSeq, false);
  }

  // Schedule mid-test disconnect + 20s later reconnect for 5 clients to prove catch-up under sustained load
  const reconnectIds = [0, 10, 20, 30, 40].filter((id) => id < CLIENT_COUNT);
  const disconnectAtMs = Math.min(90_000, Math.floor(DURATION_MS * 0.35));
  const reconnectDelayMs = Math.min(20_000, Math.floor(DURATION_MS * 0.2));
  let reconnectTriggered = false;
  let reconnected = false;
  let progressInterval: NodeJS.Timeout;

  progressInterval = setInterval(() => {
    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    const seqs = [...ballFirstSeen.keys()];
    console.log(
      `  [${elapsedSec}s/${Math.round(DURATION_MS / 1000)}s] live balls observed=${seqs.length}, samples=${allBallLatencies.length}, >1s=${overOneSecondCount}`
    );
  }, 60_000);
  progressInterval.unref?.();

  const waitUntil = (ms: number) =>
    new Promise<void>((resolve) => {
      const remain = Math.max(0, ms - (Date.now() - startedAt));
      setTimeout(resolve, remain);
    });

  await waitUntil(disconnectAtMs);
  if (!stopped && reconnectIds.length > 0) {
    reconnectTriggered = true;
    const savedSeqs = new Map<number, number>();
    for (const id of reconnectIds) {
      const t = trackers[id];
      t.disconnectedForReplay = true;
      savedSeqs.set(id, t.lastSeq);
      t.ws?.close();
      t.ws = null;
    }
    console.log(`  [RECONNECT TEST] Disconnected ${reconnectIds.length} clients for ${Math.round(reconnectDelayMs / 1000)}s...`);
    await new Promise((r) => setTimeout(r, reconnectDelayMs));
    for (const id of reconnectIds) {
      connectClient(trackers[id], savedSeqs.get(id)!, true);
    }
    reconnected = true;
    console.log(`  [RECONNECT TEST] Reconnected ${reconnectIds.length} clients with since=<lastSeq>.`);
  }

  await waitUntil(DURATION_MS);

  // Grace period of 2s so any in-flight ball finishes fanning out to all 50 sockets
  await new Promise((r) => setTimeout(r, 2000));
  stopped = true;
  clearInterval(progressInterval);

  for (const t of trackers) {
    try {
      t.ws?.close();
    } catch {
      // ignore
    }
  }

  const endBallsRes = await fetch(`${BASE}/api/matches/demo/balls?since=${startSeq}`);
  const endBallsData = (await endBallsRes.json()) as {
    lastSeq: number;
    balls: Array<{ seq: number; commentarySource: string }>;
  };

  // Ignore very last ball created during the shutdown second
  const maxCheckSeq = endBallsData.lastSeq - 1;
  const expectedSeqs: number[] = [];
  for (let s = startSeq + 1; s <= maxCheckSeq; s++) {
    expectedSeqs.push(s);
  }

  let totalMissing = 0;
  let totalDuplicates = 0;
  let totalOutOfOrder = 0;
  let totalReplayedOnReconnect = 0;
  let totalReconnectDups = 0;

  for (const t of trackers) {
    totalDuplicates += t.duplicateCount;
    totalOutOfOrder += t.outOfOrderCount;
    totalReplayedOnReconnect += t.replayedCount;
    totalReconnectDups += t.reconnectDupCount;
    for (const s of expectedSeqs) {
      if (!t.receivedSeqs.has(s)) {
        totalMissing += 1;
      }
    }
  }

  const sortedLat = [...allBallLatencies].sort((a, b) => a - b);
  const minMs = sortedLat[0] ?? 0;
  const maxMs = sortedLat[sortedLat.length - 1] ?? 0;
  const avgMs = sortedLat.length
    ? Number((sortedLat.reduce((a, b) => a + b, 0) / sortedLat.length).toFixed(2))
    : 0;
  const p50Ms = percentile(sortedLat, 50);
  const p95Ms = percentile(sortedLat, 95);

  const sourceCounts: Record<string, number> = {};
  for (const b of endBallsData.balls) {
    sourceCounts[b.commentarySource] = (sourceCounts[b.commentarySource] ?? 0) + 1;
  }

  const report = {
    executedAt: new Date().toISOString(),
    durationSec: Math.round((Date.now() - startedAt) / 1000),
    clientCount: CLIENT_COUNT,
    pubsubMode: health.pubsub,
    seqRange: `${startSeq + 1}..${maxCheckSeq}`,
    expectedBallsPerClient: expectedSeqs.length,
    totalExpectedDeliveries: expectedSeqs.length * CLIENT_COUNT,
    totalLatencySamples: sortedLat.length,
    latencyMs: { min: minMs, avg: avgMs, p50: p50Ms, p95: p95Ms, max: maxMs },
    overOneSecondCount,
    totalMissing,
    totalDuplicates,
    totalOutOfOrder,
    reconnect: {
      triggered: reconnectTriggered,
      reconnected,
      clientIds: reconnectIds,
      disconnectSec: Math.round(reconnectDelayMs / 1000),
      totalReplayedBalls: totalReplayedOnReconnect,
      reconnectDuplicates: totalReconnectDups,
    },
    commentarySources: sourceCounts,
  };

  const outPath = path.resolve(process.cwd(), 'tests/last-load-report.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

  console.log('\n=== 5-MINUTE LOAD TEST REPORT ===');
  console.log(JSON.stringify(report, null, 2));

  assert.ok(expectedSeqs.length >= 1, 'must observe live balls during test window');
  assert.equal(totalMissing, 0, `expected 0 missing deliveries, got ${totalMissing}`);
  assert.equal(totalDuplicates, 0, `expected 0 duplicate deliveries, got ${totalDuplicates}`);
  assert.equal(totalOutOfOrder, 0, `expected 0 out-of-order deliveries, got ${totalOutOfOrder}`);
  assert.equal(overOneSecondCount, 0, `expected 0 deliveries > 1000ms, got ${overOneSecondCount}`);
  if (reconnectTriggered) {
    assert.ok(totalReplayedOnReconnect > 0, 'expected reconnected clients to receive replayed balls');
    assert.equal(totalReconnectDups, 0, 'expected 0 duplicate balls during reconnect');
  }
  console.log('[PASS] Sustained 50-client WebSocket load test passed with 0 missing / 0 dupes / 0 >1s!');
}

main().catch((err) => {
  console.error('[FAIL] Load test failed:', err);
  process.exit(1);
});
