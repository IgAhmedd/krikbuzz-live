import crypto from 'node:crypto';
import type {
  BallEvent,
  BatterStat,
  BowlerStat,
  DeliveryExtraType,
  FallOfWicket,
  InningsScorecard,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchScorecard,
  MatchSummary,
  OverSummary,
  PredictionBucket,
  PredictionRecord,
  WicketKind,
} from '../shared/types.js';
import {
  factualBallCommentary,
  generateBallCommentaryBatch,
  generateInningsSummary,
  getCommentaryBatchSize,
  getCommentaryMinIntervalMs,
  getEligibleProviders,
  isAiProviderName,
} from './ai.js';
import { db, withTransaction } from './db.js';
import { pubsub } from './pubsub.js';

interface MatchRow {
  id: string;
  title: string;
  short_title: string;
  series: string;
  venue: string;
  team_a: string;
  team_a_short: string;
  team_b: string;
  team_b_short: string;
  overs_per_innings: number;
  toss: string;
  banner_url: string;
  auto_simulate: number;
  status: 'live' | 'innings_break' | 'completed';
  current_innings: 1 | 2;
  cycle: number;
  last_seq: number;
  target: number | null;
  result_text: string | null;
  created_at: string;
  updated_at: string;
}

interface BallRow {
  id: number;
  match_id: string;
  cycle: number;
  seq: number;
  innings: 1 | 2;
  over_num: number;
  ball_in_over: number;
  over_label: string;
  batting_team: string;
  bowling_team: string;
  batter: string;
  non_striker: string;
  bowler: string;
  runs_off_bat: number;
  extras: number;
  extra_type: DeliveryExtraType;
  total_runs: number;
  is_legal: number;
  is_wicket: number;
  wicket_kind: WicketKind | null;
  dismissed_batter: string | null;
  fielder: string | null;
  short_label: string;
  commentary: string;
  commentary_source: 'pending' | 'gemini' | 'groq' | 'openrouter' | 'factual';
  created_at: string;
}

const ROSTERS: Record<string, { batters: string[]; bowlers: string[] }> = {
  India: {
    batters: [
      'R. Sharma',
      'V. Kohli',
      'S. Yadav',
      'R. Pant',
      'H. Pandya',
      'R. Jadeja',
      'A. Patel',
      'J. Bumrah',
      'A. Singh',
      'M. Siraj',
      'K. Yadav',
    ],
    bowlers: ['J. Bumrah', 'A. Singh', 'M. Siraj', 'H. Pandya', 'K. Yadav', 'A. Patel'],
  },
  Australia: {
    batters: [
      'T. Head',
      'M. Marsh',
      'G. Maxwell',
      'M. Stoinis',
      'T. David',
      'J. Inglis',
      'P. Cummins',
      'M. Starc',
      'A. Zampa',
      'J. Hazlewood',
      'N. Ellis',
    ],
    bowlers: ['M. Starc', 'P. Cummins', 'J. Hazlewood', 'A. Zampa', 'M. Stoinis', 'N. Ellis'],
  },
  Mumbai: {
    batters: [
      'R. Sharma',
      'I. Kishan',
      'S. Yadav',
      'T. Varma',
      'H. Pandya',
      'T. David',
      'R. Shepherd',
      'G. Coetzee',
      'P. Chawla',
      'J. Bumrah',
      'A. Madhwal',
    ],
    bowlers: ['J. Bumrah', 'G. Coetzee', 'H. Pandya', 'P. Chawla', 'A. Madhwal'],
  },
  Chennai: {
    batters: [
      'R. Gaikwad',
      'R. Ravindra',
      'A. Rahane',
      'S. Dube',
      'D. Mitchell',
      'M. Dhoni',
      'R. Jadeja',
      'S. Thakur',
      'D. Chahar',
      'T. Deshpande',
      'M. Pathirana',
    ],
    bowlers: ['D. Chahar', 'T. Deshpande', 'M. Pathirana', 'R. Jadeja', 'S. Thakur'],
  },
};

function rowToBall(r: BallRow): BallEvent {
  return {
    id: r.id,
    matchId: r.match_id,
    cycle: r.cycle,
    seq: r.seq,
    innings: r.innings,
    over: r.over_num,
    ballInOver: r.ball_in_over,
    overLabel: r.over_label,
    battingTeam: r.batting_team,
    bowlingTeam: r.bowling_team,
    batter: r.batter,
    nonStriker: r.non_striker,
    bowler: r.bowler,
    runsOffBat: r.runs_off_bat,
    extras: r.extras,
    extraType: r.extra_type,
    totalRuns: r.total_runs,
    isLegal: r.is_legal === 1,
    isWicket: r.is_wicket === 1,
    wicketKind: r.wicket_kind,
    dismissedBatter: r.dismissed_batter,
    fielder: r.fielder,
    shortLabel: r.short_label,
    commentary: r.commentary,
    commentarySource: r.commentary_source,
    createdAt: r.created_at,
  };
}

export function getMatchRow(matchId: string): MatchRow | null {
  const row = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId) as unknown as
    | MatchRow
    | undefined;
  return row ?? null;
}

export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(predicted: PredictionBucket, actual: PredictionBucket): number {
  const order: PredictionBucket[] = ['0-5', '6-10', '11+'];
  const diff = Math.abs(order.indexOf(predicted) - order.indexOf(actual));
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export function getBallsAfterSeq(matchId: string, since: number, limit = 500): BallEvent[] {
  const rows = db
    .prepare(
      'SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?'
    )
    .all(matchId, Math.max(0, Math.floor(since)), limit) as unknown as BallRow[];
  return rows.map(rowToBall);
}

function getCycleBalls(matchId: string, cycle: number): BallEvent[] {
  const rows = db
    .prepare(
      'SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC'
    )
    .all(matchId, cycle) as unknown as BallRow[];
  return rows.map(rowToBall);
}

function computeInnings(
  innings: 1 | 2,
  battingTeam: string,
  bowlingTeam: string,
  balls: BallEvent[],
  oversPerInnings: number
): {
  card: InningsScorecard;
  striker: string;
  nonStriker: string;
  nextBatterIndex: number;
  currentBowler: string;
  partnershipRuns: number;
  partnershipBalls: number;
} {
  const batRoster = ROSTERS[battingTeam]?.batters ?? ROSTERS.India.batters;
  const bowlRoster = ROSTERS[bowlingTeam]?.bowlers ?? ROSTERS.Australia.bowlers;

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let extras = 0;
  let fours = 0;
  let sixes = 0;
  let partnershipRuns = 0;
  let partnershipBalls = 0;

  let striker = batRoster[0];
  let nonStriker = batRoster[1];
  let nextBatterIndex = 2;

  const batterMap = new Map<
    string,
    { runs: number; balls: number; fours: number; sixes: number; isOut: boolean; dismissal: string }
  >();
  const ensureBatter = (name: string) => {
    let s = batterMap.get(name);
    if (!s) {
      s = { runs: 0, balls: 0, fours: 0, sixes: 0, isOut: false, dismissal: 'not out' };
      batterMap.set(name, s);
    }
    return s;
  };
  ensureBatter(striker);
  ensureBatter(nonStriker);

  const bowlerMap = new Map<
    string,
    { legalBalls: number; runs: number; wickets: number; maidens: number; overRuns: Map<number, number>; overLegal: Map<number, number> }
  >();
  const ensureBowler = (name: string) => {
    let bw = bowlerMap.get(name);
    if (!bw) {
      bw = {
        legalBalls: 0,
        runs: 0,
        wickets: 0,
        maidens: 0,
        overRuns: new Map(),
        overLegal: new Map(),
      };
      bowlerMap.set(name, bw);
    }
    return bw;
  };

  const fallOfWickets: FallOfWicket[] = [];
  const overMap = new Map<number, { runs: number; wickets: number; balls: string[]; bowler: string; legalCount: number }>();

  let currentBowler = bowlRoster[0];

  for (const ball of balls) {
    striker = ball.batter;
    nonStriker = ball.nonStriker;
    currentBowler = ball.bowler;

    const bStat = ensureBatter(ball.batter);
    ensureBatter(ball.nonStriker);
    const bwStat = ensureBowler(ball.bowler);

    runs += ball.totalRuns;
    extras += ball.extras;
    partnershipRuns += ball.totalRuns;

    if (ball.extraType !== 'wide') {
      bStat.balls += 1;
      partnershipBalls += 1;
    }
    bStat.runs += ball.runsOffBat;
    if (ball.runsOffBat === 4) {
      bStat.fours += 1;
      fours += 1;
    }
    if (ball.runsOffBat === 6) {
      bStat.sixes += 1;
      sixes += 1;
    }

    // Byes & leg-byes are not charged against the bowler
    const bowlerConceded =
      ball.extraType === 'bye' || ball.extraType === 'legbye' ? 0 : ball.totalRuns;
    bwStat.runs += bowlerConceded;
    bwStat.overRuns.set(ball.over, (bwStat.overRuns.get(ball.over) ?? 0) + bowlerConceded);

    if (ball.isLegal) {
      legalBalls += 1;
      bwStat.legalBalls += 1;
      bwStat.overLegal.set(ball.over, (bwStat.overLegal.get(ball.over) ?? 0) + 1);
    }

    let ov = overMap.get(ball.over);
    if (!ov) {
      ov = { runs: 0, wickets: 0, balls: [], bowler: ball.bowler, legalCount: 0 };
      overMap.set(ball.over, ov);
    }
    ov.runs += ball.totalRuns;
    ov.balls.push(ball.shortLabel);
    if (ball.isLegal) ov.legalCount += 1;

    if (ball.isWicket) {
      wickets += 1;
      ov.wickets += 1;
      const outName = ball.dismissedBatter ?? ball.batter;
      const outStat = ensureBatter(outName);
      outStat.isOut = true;
      if (ball.wicketKind === 'caught' && ball.fielder) {
        outStat.dismissal = `c ${ball.fielder} b ${ball.bowler}`;
      } else if (ball.wicketKind === 'bowled') {
        outStat.dismissal = `b ${ball.bowler}`;
      } else if (ball.wicketKind === 'lbw') {
        outStat.dismissal = `lbw b ${ball.bowler}`;
      } else if (ball.wicketKind === 'stumped' && ball.fielder) {
        outStat.dismissal = `st ${ball.fielder} b ${ball.bowler}`;
      } else if (ball.wicketKind === 'run out' && ball.fielder) {
        outStat.dismissal = `run out (${ball.fielder})`;
      } else {
        outStat.dismissal = `${ball.wicketKind ?? 'out'} b ${ball.bowler}`;
      }

      if (ball.wicketKind !== 'run out') {
        bwStat.wickets += 1;
      }

      fallOfWickets.push({
        wicketNum: wickets,
        score: runs,
        overLabel: ball.overLabel,
        batter: outName,
        kind: ball.wicketKind ?? 'out',
      });

      partnershipRuns = 0;
      partnershipBalls = 0;

      if (nextBatterIndex < batRoster.length) {
        const incoming = batRoster[nextBatterIndex++];
        if (outName === striker) {
          striker = incoming;
        } else {
          nonStriker = incoming;
        }
        ensureBatter(incoming);
      }
    } else {
      // Rotate strike on odd running runs
      const runningRuns =
        ball.extraType === 'wide' ? Math.max(0, ball.extras - 1) : ball.runsOffBat + (ball.extraType === 'bye' || ball.extraType === 'legbye' ? ball.extras : 0);
      if (runningRuns % 2 === 1) {
        [striker, nonStriker] = [nonStriker, striker];
      }
    }

    // End of over: swap strike and select next bowler
    if (ball.isLegal && legalBalls % 6 === 0) {
      [striker, nonStriker] = [nonStriker, striker];
      const nextOverIdx = Math.floor(legalBalls / 6);
      currentBowler = bowlRoster[nextOverIdx % bowlRoster.length];
    }
  }

  for (const [, bw] of bowlerMap) {
    let maidens = 0;
    for (const [ovNum, count] of bw.overLegal) {
      if (count === 6 && (bw.overRuns.get(ovNum) ?? 0) === 0) {
        maidens += 1;
      }
    }
    bw.maidens = maidens;
  }

  const batters: BatterStat[] = [...batterMap.entries()].map(([name, s]) => ({
    name,
    runs: s.runs,
    balls: s.balls,
    fours: s.fours,
    sixes: s.sixes,
    strikeRate: s.balls > 0 ? Number(((s.runs / s.balls) * 100).toFixed(1)) : 0,
    isOut: s.isOut,
    dismissal: s.dismissal,
    isStriker: name === striker && !s.isOut,
    isNonStriker: name === nonStriker && !s.isOut,
  }));

  const bowlers: BowlerStat[] = [...bowlerMap.entries()].map(([name, bw]) => ({
    name,
    legalBalls: bw.legalBalls,
    overs: formatOvers(bw.legalBalls),
    maidens: bw.maidens,
    runs: bw.runs,
    wickets: bw.wickets,
    economy: bw.legalBalls > 0 ? Number((bw.runs / (bw.legalBalls / 6)).toFixed(2)) : 0,
    isCurrent: name === currentBowler,
  }));

  const overSummaries: OverSummary[] = [...overMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([over, o]) => ({
      over,
      runs: o.runs,
      wickets: o.wickets,
      balls: o.balls,
      bowler: o.bowler,
      complete: o.legalCount === 6,
    }));

  const maxLegalBalls = oversPerInnings * 6;
  const isComplete = legalBalls >= maxLegalBalls || wickets >= 10;

  return {
    card: {
      innings,
      battingTeam,
      bowlingTeam,
      runs,
      wickets,
      legalBalls,
      overs: formatOvers(legalBalls),
      runRate: legalBalls > 0 ? Number((runs / (legalBalls / 6)).toFixed(2)) : 0,
      extras,
      fours,
      sixes,
      batters,
      bowlers,
      fallOfWickets,
      overSummaries,
      isComplete,
    },
    striker,
    nonStriker,
    nextBatterIndex,
    currentBowler,
    partnershipRuns,
    partnershipBalls,
  };
}

export function buildScorecard(matchId: string): MatchScorecard | null {
  const match = getMatchRow(matchId);
  if (!match) return null;

  const balls = getCycleBalls(matchId, match.cycle);
  const inn1Balls = balls.filter((b) => b.innings === 1);
  const inn2Balls = balls.filter((b) => b.innings === 2);

  const inn1 = computeInnings(1, match.team_a, match.team_b, inn1Balls, match.overs_per_innings);
  const inningsList: InningsScorecard[] = [inn1.card];

  let activeInfo = inn1;
  let target: number | null = match.target;
  let requiredRuns: number | null = null;
  let requiredBalls: number | null = null;
  let requiredRunRate: number | null = null;

  if (match.current_innings === 2 || inn2Balls.length > 0) {
    const inn2 = computeInnings(2, match.team_b, match.team_a, inn2Balls, match.overs_per_innings);
    inningsList.push(inn2.card);
    activeInfo = inn2;
    target = inn1.card.runs + 1;
    const totalBalls = match.overs_per_innings * 6;
    requiredRuns = Math.max(0, target - inn2.card.runs);
    requiredBalls = Math.max(0, totalBalls - inn2.card.legalBalls);
    requiredRunRate =
      requiredBalls > 0 ? Number((requiredRuns / (requiredBalls / 6)).toFixed(2)) : 0;
  }

  const activeBalls = match.current_innings === 1 ? inn1Balls : inn2Balls;
  const activeCard = activeInfo.card;
  const currentOverLegalBalls = activeCard.legalBalls % 6;
  const currentOver = Math.min(
    match.overs_per_innings,
    Math.floor(activeCard.legalBalls / 6) + 1
  );
  // An over is "started" as soon as any ball (even a wide/noball) has been delivered in it
  const currentOverStarted = activeBalls.some((b) => b.over === currentOver);
  const nextPredictableOver = currentOverStarted ? currentOver + 1 : currentOver;
  const canPredictNextOver =
    match.status === 'live' && nextPredictableOver <= match.overs_per_innings;

  const recentBalls = [...balls].reverse().slice(0, 30);

  return {
    matchId: match.id,
    cycle: match.cycle,
    lastSeq: match.last_seq,
    status: match.status,
    currentInnings: match.current_innings,
    oversPerInnings: match.overs_per_innings,
    target,
    requiredRuns,
    requiredBalls,
    requiredRunRate,
    resultText: match.result_text,
    currentOver,
    currentOverLegalBalls,
    currentOverStarted,
    nextPredictableOver,
    canPredictNextOver,
    recentBalls,
    innings: inningsList,
    partnershipRuns: activeInfo.partnershipRuns,
    partnershipBalls: activeInfo.partnershipBalls,
    updatedAt: match.updated_at,
  };
}

export function listMatches(): MatchSummary[] {
  const rows = db.prepare('SELECT * FROM matches ORDER BY id = ? DESC, id ASC').all('demo') as unknown as MatchRow[];
  return rows.map((m) => {
    const sc = buildScorecard(m.id);
    const active = sc?.innings.find((i) => i.innings === m.current_innings) ?? sc?.innings[0];
    const scoreLine = active
      ? `${active.battingTeam === m.team_a ? m.team_a_short : m.team_b_short} ${active.runs}/${active.wickets}`
      : `${m.team_a_short} 0/0`;
    const oversLine = active ? `${active.overs} / ${m.overs_per_innings} ov` : `0.0 / ${m.overs_per_innings} ov`;
    let subLine = m.toss;
    if (m.result_text) subLine = m.result_text;
    else if (sc && sc.requiredRuns !== null && sc.requiredBalls !== null && sc.target !== null) {
      subLine = `${m.team_b_short} need ${sc.requiredRuns} off ${sc.requiredBalls} balls`;
    } else if (active) {
      subLine = `CRR ${active.runRate.toFixed(2)} · ${m.venue}`;
    }

    return {
      id: m.id,
      title: m.title,
      shortTitle: m.short_title,
      series: m.series,
      venue: m.venue,
      teamA: m.team_a,
      teamAShort: m.team_a_short,
      teamB: m.team_b,
      teamBShort: m.team_b_short,
      oversPerInnings: m.overs_per_innings,
      toss: m.toss,
      bannerUrl: m.banner_url,
      autoSimulate: m.auto_simulate === 1,
      status: m.status,
      currentInnings: m.current_innings,
      cycle: m.cycle,
      lastSeq: m.last_seq,
      scoreLine,
      oversLine,
      subLine,
    };
  });
}

export function getInningsSummaries(matchId: string, cycle?: number): InningsSummaryRecord[] {
  const match = getMatchRow(matchId);
  if (!match) return [];
  const targetCycle = cycle ?? match.cycle;
  const rows = db
    .prepare(
      'SELECT * FROM innings_summaries WHERE match_id = ? AND cycle = ? ORDER BY innings ASC'
    )
    .all(matchId, targetCycle) as Array<{
    id: string;
    match_id: string;
    cycle: number;
    innings: 1 | 2;
    batting_team: string;
    score_text: string;
    headline: string;
    highlights_json: string;
    source: 'gemini' | 'groq' | 'openrouter' | 'factual';
    created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    matchId: r.match_id,
    cycle: r.cycle,
    innings: r.innings,
    battingTeam: r.batting_team,
    scoreText: r.score_text,
    headline: r.headline,
    highlights: JSON.parse(r.highlights_json) as string[],
    source: r.source,
    createdAt: r.created_at,
  }));
}

export function getLeaderboard(matchId: string): LeaderboardEntry[] {
  const rows = db
    .prepare(
      `
      SELECT
        u.id as user_id,
        u.name as name,
        COALESCE(SUM(CASE WHEN p.status = 'scored' THEN p.points ELSE 0 END), 0) as points,
        COALESCE(SUM(CASE WHEN p.status = 'scored' AND p.points = 10 THEN 1 ELSE 0 END), 0) as exact_hits,
        COALESCE(SUM(CASE WHEN p.status = 'scored' AND p.points = 3 THEN 1 ELSE 0 END), 0) as adjacent_hits,
        COUNT(p.id) as total_predictions,
        COALESCE(SUM(CASE WHEN p.status = 'pending' THEN 1 ELSE 0 END), 0) as pending_predictions
      FROM predictions p
      JOIN users u ON u.id = p.user_id
      WHERE p.match_id = ?
      GROUP BY u.id, u.name
      ORDER BY points DESC, exact_hits DESC, adjacent_hits DESC, u.name ASC
      LIMIT 50
      `
    )
    .all(matchId) as Array<{
    user_id: string;
    name: string;
    points: number;
    exact_hits: number;
    adjacent_hits: number;
    total_predictions: number;
    pending_predictions: number;
  }>;

  return rows.map((r, idx) => ({
    rank: idx + 1,
    userId: r.user_id,
    name: r.name,
    points: Number(r.points),
    exactHits: Number(r.exact_hits),
    adjacentHits: Number(r.adjacent_hits),
    totalPredictions: Number(r.total_predictions),
    pendingPredictions: Number(r.pending_predictions),
  }));
}

export function getUserPredictions(matchId: string, userId: string): PredictionRecord[] {
  const rows = db
    .prepare(
      `
      SELECT p.*, u.name as user_name
      FROM predictions p
      JOIN users u ON u.id = p.user_id
      WHERE p.match_id = ? AND p.user_id = ?
      ORDER BY p.created_at DESC
      LIMIT 40
      `
    )
    .all(matchId, userId) as Array<{
    id: string;
    match_id: string;
    cycle: number;
    user_id: string;
    user_name: string;
    innings: 1 | 2;
    over_num: number;
    bucket: PredictionBucket;
    actual_runs: number | null;
    actual_bucket: PredictionBucket | null;
    points: number | null;
    status: 'pending' | 'scored';
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    matchId: r.match_id,
    cycle: r.cycle,
    userId: r.user_id,
    userName: r.user_name,
    innings: r.innings,
    over: r.over_num,
    bucket: r.bucket,
    actualRuns: r.actual_runs,
    actualBucket: r.actual_bucket,
    points: r.points,
    status: r.status,
    createdAt: r.created_at,
  }));
}

export type ForcedOutcome = '0' | '1' | '2' | '3' | '4' | '6' | 'W' | 'Wd' | 'Nb';

function pickRandomOutcome(oversLeft: number, wickets: number): ForcedOutcome {
  const r = Math.random();
  const deathBonus = oversLeft <= 2 ? 0.08 : 0;
  const wicketFactor = wickets >= 7 ? 0.7 : 1;

  if (r < 0.045) return 'Wd';
  if (r < 0.06) return 'Nb';
  if (r < (0.125 + deathBonus * 0.25) * wicketFactor) return 'W';
  if (r < 0.34) return '0';
  if (r < 0.64) return '1';
  if (r < 0.75) return '2';
  if (r < 0.77) return '3';
  if (r < 0.90 - deathBonus * 0.4) return '4';
  return '6';
}

function scoreCompletedOver(matchId: string, cycle: number, innings: 1 | 2, overNum: number): number {
  const overStats = db
    .prepare(
      'SELECT COALESCE(SUM(total_runs), 0) as total_runs FROM balls WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ?'
    )
    .get(matchId, cycle, innings, overNum) as { total_runs: number };

  const actualRuns = Number(overStats.total_runs);
  const actualBucket = bucketForRuns(actualRuns);

  const pending = db
    .prepare(
      "SELECT id, user_id, bucket FROM predictions WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ? AND status = 'pending'"
    )
    .all(matchId, cycle, innings, overNum) as Array<{
    id: string;
    user_id: string;
    bucket: PredictionBucket;
  }>;

  if (pending.length === 0) return 0;

  const updatePred = db.prepare(
    "UPDATE predictions SET actual_runs = ?, actual_bucket = ?, points = ?, status = 'scored' WHERE id = ?"
  );

  for (const pred of pending) {
    const pts = scorePrediction(pred.bucket, actualBucket);
    updatePred.run(actualRuns, actualBucket, pts, pred.id);
  }

  return pending.length;
}

export function startNewCycle(matchId: string): MatchScorecard {
  const match = getMatchRow(matchId);
  if (!match) throw new Error('Match not found');
  const now = new Date().toISOString();

  // Keep seq strictly increasing across demo loop restarts so reconnecting clients never lose monotonic ordering
  db.prepare(
    `UPDATE matches
     SET cycle = cycle + 1,
         current_innings = 1,
         status = 'live',
         target = NULL,
         result_text = NULL,
         updated_at = ?
     WHERE id = ?`
  ).run(now, matchId);

  const scorecard = buildScorecard(matchId)!;
  pubsub.publish(`match:${matchId}`, {
    type: 'match_reset',
    matchId,
    cycle: scorecard.cycle,
    lastSeq: scorecard.lastSeq,
    scorecard,
  });
  return scorecard;
}

export function simulateDelivery(matchId: string, forcedOutcome?: ForcedOutcome): {
  ball: BallEvent;
  scorecard: MatchScorecard;
} {
  const result = withTransaction(() => {
    const match = getMatchRow(matchId);
    if (!match) throw new Error('Match not found');

    if (match.status === 'completed') {
      throw new Error('MATCH_COMPLETED');
    }

    const cycleBalls = getCycleBalls(matchId, match.cycle);
    const activeInnings = match.current_innings;
    const battingTeam = activeInnings === 1 ? match.team_a : match.team_b;
    const bowlingTeam = activeInnings === 1 ? match.team_b : match.team_a;
    const activeBalls = cycleBalls.filter((b) => b.innings === activeInnings);
    const activeState = computeInnings(
      activeInnings,
      battingTeam,
      bowlingTeam,
      activeBalls,
      match.overs_per_innings
    );

    const legalSoFar = activeState.card.legalBalls;
    const overNum = Math.floor(legalSoFar / 6) + 1;
    const oversLeft = match.overs_per_innings - overNum + 1;
    const outcome = forcedOutcome ?? pickRandomOutcome(oversLeft, activeState.card.wickets);

    let runsOffBat = 0;
    let extras = 0;
    let extraType: DeliveryExtraType = 'none';
    let isLegal = true;
    let isWicket = false;
    let wicketKind: WicketKind | null = null;
    let dismissedBatter: string | null = null;
    let fielder: string | null = null;
    let shortLabel = String(outcome);

    const fielders = ROSTERS[bowlingTeam]?.batters ?? ROSTERS.Australia.batters;

    switch (outcome) {
      case '0':
        runsOffBat = 0;
        break;
      case '1':
        runsOffBat = 1;
        break;
      case '2':
        runsOffBat = 2;
        break;
      case '3':
        runsOffBat = 3;
        break;
      case '4':
        runsOffBat = 4;
        break;
      case '6':
        runsOffBat = 6;
        break;
      case 'Wd':
        extras = 1;
        extraType = 'wide';
        isLegal = false;
        shortLabel = 'Wd';
        break;
      case 'Nb':
        extras = 1;
        runsOffBat = Math.random() < 0.35 ? 4 : Math.random() < 0.6 ? 1 : 0;
        extraType = 'noball';
        isLegal = false;
        shortLabel = runsOffBat > 0 ? `Nb+${runsOffBat}` : 'Nb';
        break;
      case 'W': {
        isWicket = true;
        const kinds: WicketKind[] = ['caught', 'bowled', 'lbw', 'caught', 'stumped', 'run out'];
        wicketKind = kinds[Math.floor(Math.random() * kinds.length)];
        dismissedBatter = activeState.striker;
        if (wicketKind === 'caught' || wicketKind === 'stumped' || wicketKind === 'run out') {
          fielder = fielders[Math.floor(Math.random() * fielders.length)];
        }
        shortLabel = 'W';
        break;
      }
    }

    const totalRuns = runsOffBat + extras;
    const nextLegalCount = isLegal ? legalSoFar + 1 : legalSoFar;
    const ballInOver = isLegal ? ((nextLegalCount - 1) % 6) + 1 : legalSoFar % 6;
    const overLabel = isLegal
      ? `${Math.floor((nextLegalCount - 1) / 6)}.${ballInOver}`
      : `${Math.floor(legalSoFar / 6)}.${legalSoFar % 6}`;

    const nextSeq = match.last_seq + 1;
    const now = new Date().toISOString();

    const tempBall: BallEvent = {
      id: 0,
      matchId,
      cycle: match.cycle,
      seq: nextSeq,
      innings: activeInnings,
      over: overNum,
      ballInOver,
      overLabel,
      battingTeam,
      bowlingTeam,
      batter: activeState.striker,
      nonStriker: activeState.nonStriker,
      bowler: activeState.currentBowler,
      runsOffBat,
      extras,
      extraType,
      totalRuns,
      isLegal,
      isWicket,
      wicketKind,
      dismissedBatter,
      fielder,
      shortLabel,
      commentary: '',
      commentarySource: 'pending',
      createdAt: now,
    };
    const initialCommentary = factualBallCommentary(tempBall);

    const insertRes = db
      .prepare(
        `INSERT INTO balls (
          match_id, cycle, seq, innings, over_num, ball_in_over, over_label,
          batting_team, bowling_team, batter, non_striker, bowler,
          runs_off_bat, extras, extra_type, total_runs, is_legal, is_wicket,
          wicket_kind, dismissed_batter, fielder, short_label, commentary,
          commentary_source, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        matchId,
        match.cycle,
        nextSeq,
        activeInnings,
        overNum,
        ballInOver,
        overLabel,
        battingTeam,
        bowlingTeam,
        activeState.striker,
        activeState.nonStriker,
        activeState.currentBowler,
        runsOffBat,
        extras,
        extraType,
        totalRuns,
        isLegal ? 1 : 0,
        isWicket ? 1 : 0,
        wicketKind,
        dismissedBatter,
        fielder,
        shortLabel,
        initialCommentary,
        'factual',
        now
      );

    const ball: BallEvent = {
      ...tempBall,
      id: Number(insertRes.lastInsertRowid),
      commentary: initialCommentary,
      commentarySource: 'factual',
    };

    const newRuns = activeState.card.runs + totalRuns;
    const newWickets = activeState.card.wickets + (isWicket ? 1 : 0);
    const maxLegal = match.overs_per_innings * 6;

    let nextInnings: 1 | 2 = activeInnings;
    let nextStatus: 'live' | 'innings_break' | 'completed' = 'live';
    let nextTarget: number | null = match.target;
    let resultText: string | null = match.result_text;
    let completedInnings: 1 | 2 | null = null;

    if (activeInnings === 1 && (nextLegalCount >= maxLegal || newWickets >= 10)) {
      completedInnings = 1;
      nextTarget = newRuns + 1;
      nextInnings = 2;
      nextStatus = 'live';
    } else if (activeInnings === 2) {
      const targetVal = match.target ?? 0;
      if (targetVal > 0 && newRuns >= targetVal) {
        completedInnings = 2;
        nextStatus = 'completed';
        const wktsLeft = Math.max(1, 10 - newWickets);
        resultText = `${match.team_b} won by ${wktsLeft} wicket${wktsLeft === 1 ? '' : 's'}`;
      } else if (nextLegalCount >= maxLegal || newWickets >= 10) {
        completedInnings = 2;
        nextStatus = 'completed';
        if (newRuns === targetVal - 1) {
          resultText = 'Match Tied';
        } else {
          const margin = targetVal - 1 - newRuns;
          resultText = `${match.team_a} won by ${margin} run${margin === 1 ? '' : 's'}`;
        }
      }
    }

    // Score predictions when an over finishes normally OR when the innings ends early (all out / target chased)
    const overCompleted = (isLegal && nextLegalCount % 6 === 0) || completedInnings !== null;
    let scoredCount = 0;
    if (overCompleted) {
      scoredCount = scoreCompletedOver(matchId, match.cycle, activeInnings, overNum);
    }

    db.prepare(
      `UPDATE matches
       SET last_seq = ?,
           current_innings = ?,
           status = ?,
           target = ?,
           result_text = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(nextSeq, nextInnings, nextStatus, nextTarget, resultText, now, matchId);

    const scorecard = buildScorecard(matchId)!;

    return { ball, scorecard, scoredCount, overCompleted, overNum, activeInnings, completedInnings, matchTitle: match.title, cycle: match.cycle };
  });

  // Immediately broadcast the live ball over Pub/Sub -> WebSocket (NEVER blocked by AI!)
  pubsub.publish(`match:${matchId}`, {
    type: 'ball',
    seq: result.ball.seq,
    matchId,
    over: result.ball.overLabel,
    runs: result.ball.totalRuns,
    wicket: result.ball.isWicket,
    shortLabel: result.ball.shortLabel,
    commentary: result.ball.commentary,
    ball: result.ball,
    scorecard: result.scorecard,
  });

  if (result.overCompleted && result.scoredCount > 0) {
    const leaderboard = getLeaderboard(matchId);
    pubsub.publish(`match:${matchId}`, {
      type: 'leaderboard',
      matchId,
      over: result.overNum,
      innings: result.activeInnings,
      leaderboard,
    });
  }

  // Fire-and-forget AI commentary enrichment (M6a: never blocks live feed)
  enqueueCommentary(matchId, result.ball, result.scorecard);

  // Fire-and-forget AI innings summary when an innings ends (G2)
  if (result.completedInnings) {
    const card = result.scorecard.innings.find((i) => i.innings === result.completedInnings);
    if (card) {
      enqueueInningsSummary(matchId, result.cycle, result.matchTitle, card);
    }
  }

  return { ball: result.ball, scorecard: result.scorecard };
}

// Bounded FIFO queue with quota-aware batching so rapid deliveries enrich cleanly without blocking the live feed
let activeCommentaryJobs = 0;
const MAX_CONCURRENT_COMMENTARY = 1;
const MAX_QUEUED_COMMENTARY = 18;
const commentaryQueue: Array<{ matchId: string; ball: BallEvent; scorecard: MatchScorecard }> = [];
let commentaryRetryTimer: NodeJS.Timeout | null = null;

function scheduleCommentaryRetry(delayMs: number): void {
  if (commentaryRetryTimer || commentaryQueue.length === 0) return;
  commentaryRetryTimer = setTimeout(() => {
    commentaryRetryTimer = null;
    pumpCommentaryQueue();
  }, Math.max(200, delayMs));
  commentaryRetryTimer.unref?.();
}

function pumpCommentaryQueue(): void {
  while (activeCommentaryJobs < MAX_CONCURRENT_COMMENTARY && commentaryQueue.length > 0) {
    // If all configured providers are in cooldown/quota pause, keep factual commentary intact without draining into no-ops
    if (getEligibleProviders(false).length === 0) {
      commentaryQueue.length = 0;
      return;
    }
    // Respect soft per-provider spacing by deferring cleanly instead of dropping deliveries
    if (getEligibleProviders(true).length === 0) {
      scheduleCommentaryRetry(Math.max(250, getCommentaryMinIntervalMs()));
      return;
    }

    const batchSize = Math.min(getCommentaryBatchSize(), commentaryQueue.length);
    const batch = commentaryQueue.splice(0, batchSize);
    activeCommentaryJobs += 1;

    void generateBallCommentaryBatch(batch)
      .then((results) => {
        const updateStmt = db.prepare(
          'UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?'
        );
        for (let i = 0; i < results.length; i++) {
          const res = results[i];
          const job = batch[i];
          if (job && isAiProviderName(res.source) && res.text) {
            updateStmt.run(res.text, res.source, job.matchId, job.ball.seq);
            pubsub.publish(`match:${job.matchId}`, {
              type: 'commentary',
              matchId: job.matchId,
              seq: job.ball.seq,
              commentary: res.text,
              commentarySource: res.source,
            });
          }
        }
      })
      .catch(() => {
        // Keep factual ball-based commentary intact
      })
      .finally(() => {
        activeCommentaryJobs = Math.max(0, activeCommentaryJobs - 1);
        if (commentaryQueue.length > 0) {
          scheduleCommentaryRetry(Math.max(250, getCommentaryMinIntervalMs()));
        }
      });
  }
}

function enqueueCommentary(matchId: string, ball: BallEvent, scorecard: MatchScorecard): void {
  if (commentaryQueue.length >= MAX_QUEUED_COMMENTARY) {
    commentaryQueue.shift();
  }
  commentaryQueue.push({ matchId, ball, scorecard });
  pumpCommentaryQueue();
}

function enqueueInningsSummary(
  matchId: string,
  cycle: number,
  matchTitle: string,
  card: InningsScorecard
): void {
  void generateInningsSummary(matchTitle, card)
    .then((res) => {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const scoreText = `${card.runs}/${card.wickets} (${card.overs} ov)`;
      db.prepare(
        `INSERT OR IGNORE INTO innings_summaries (
          id, match_id, cycle, innings, batting_team, score_text,
          headline, highlights_json, source, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        matchId,
        cycle,
        card.innings,
        card.battingTeam,
        scoreText,
        res.headline,
        JSON.stringify(res.highlights),
        res.source,
        now
      );

      const summary: InningsSummaryRecord = {
        id,
        matchId,
        cycle,
        innings: card.innings,
        battingTeam: card.battingTeam,
        scoreText,
        headline: res.headline,
        highlights: res.highlights,
        source: res.source,
        createdAt: now,
      };
      pubsub.publish(`match:${matchId}`, {
        type: 'innings_summary',
        matchId,
        summary,
      });
    })
    .catch(() => {
      // Silent best-effort summary
    });
}

// Always-live simulator loop for `demo` (and any match with auto_simulate = 1)
const simulatorIntervals = new Map<string, NodeJS.Timeout>();
const restartCooldown = new Map<string, number>();

export function seedInitialDemoBalls(): void {
  const demo = getMatchRow('demo');
  if (demo && demo.last_seq === 0) {
    // Seed 9 realistic deliveries (1.3 overs) so the match centre opens alive & full immediately
    const opening: ForcedOutcome[] = ['0', '4', '1', '0', '6', '2', '1', 'W', '4'];
    for (const outcome of opening) {
      simulateDelivery('demo', outcome);
    }
  }
  const miCsk = getMatchRow('mi-csk');
  if (miCsk && miCsk.last_seq === 0) {
    const opening: ForcedOutcome[] = ['1', '0', '4', '6', '1', '0', '4', 'W'];
    for (const outcome of opening) {
      simulateDelivery('mi-csk', outcome);
    }
  }
}

export function startSimulatorForMatch(matchId: string, intervalMs = 2800): void {
  if (simulatorIntervals.has(matchId)) return;
  const timer = setInterval(() => {
    try {
      const m = getMatchRow(matchId);
      if (!m || m.auto_simulate !== 1) return;

      // Cross-instance duplicate tick guard: if another process just updated this match, skip tick
      const elapsedMs = Date.now() - Date.parse(m.updated_at);
      if (Number.isFinite(elapsedMs) && elapsedMs < intervalMs - 500) {
        return;
      }

      if (m.status === 'completed') {
        const ticks = (restartCooldown.get(matchId) ?? 0) + 1;
        restartCooldown.set(matchId, ticks);
        if (ticks >= 3) {
          restartCooldown.delete(matchId);
          startNewCycle(matchId);
        }
        return;
      }

      simulateDelivery(matchId);
    } catch (err) {
      console.error(`[simulator:${matchId}] error:`, err);
    }
  }, intervalMs);
  timer.unref?.();
  simulatorIntervals.set(matchId, timer);
}

export function setAutoSimulate(matchId: string, enabled: boolean): void {
  db.prepare('UPDATE matches SET auto_simulate = ?, updated_at = ? WHERE id = ?').run(
    enabled ? 1 : 0,
    new Date().toISOString(),
    matchId
  );
  if (enabled) {
    startSimulatorForMatch(matchId, 2800);
  }
}

export function startAllAutoSimulators(): void {
  const rows = db
    .prepare('SELECT id FROM matches WHERE auto_simulate = 1')
    .all() as Array<{ id: string }>;
  for (const row of rows) {
    startSimulatorForMatch(row.id, 2800);
  }
}

export function stopAllSimulators(): void {
  if (commentaryRetryTimer) {
    clearTimeout(commentaryRetryTimer);
    commentaryRetryTimer = null;
  }
  for (const timer of simulatorIntervals.values()) {
    clearInterval(timer);
  }
  simulatorIntervals.clear();
}
