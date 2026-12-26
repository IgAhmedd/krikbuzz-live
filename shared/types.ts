export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';

export type DeliveryExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';

export type WicketKind = 'bowled' | 'caught' | 'lbw' | 'run out' | 'stumped' | 'caught & bowled';

export type AiProviderName = 'gemini' | 'groq' | 'openrouter';

export type AiSource = AiProviderName | 'factual';

export interface BallEvent {
  id: number;
  matchId: string;
  cycle: number;
  seq: number;
  innings: 1 | 2;
  over: number; // 1-based over number (1 = 0.1..0.6)
  ballInOver: number; // 1-based legal ball index within over (0 for wide/noball before increment)
  overLabel: string; // e.g. "3.4"
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  nonStriker: string;
  bowler: string;
  runsOffBat: number;
  extras: number;
  extraType: DeliveryExtraType;
  totalRuns: number; // runsOffBat + extras
  isLegal: boolean;
  isWicket: boolean;
  wicketKind: WicketKind | null;
  dismissedBatter: string | null;
  fielder: string | null;
  shortLabel: string; // "0" | "1" | "4" | "6" | "W" | "Wd" | "Nb" | "1B" | "2LB"
  commentary: string;
  commentarySource: 'pending' | AiSource;
  createdAt: string;
}

export interface BatterStat {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
  dismissal: string;
  isStriker: boolean;
  isNonStriker: boolean;
}

export interface BowlerStat {
  name: string;
  legalBalls: number;
  overs: string;
  maidens: number;
  runs: number;
  wickets: number;
  economy: number;
  isCurrent: boolean;
}

export interface FallOfWicket {
  wicketNum: number;
  score: number;
  overLabel: string;
  batter: string;
  kind: string;
}

export interface OverSummary {
  over: number;
  runs: number;
  wickets: number;
  balls: string[];
  bowler: string;
  complete: boolean;
}

export interface InningsScorecard {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  fours: number;
  sixes: number;
  batters: BatterStat[];
  bowlers: BowlerStat[];
  fallOfWickets: FallOfWicket[];
  overSummaries: OverSummary[];
  isComplete: boolean;
}

export interface MatchScorecard {
  matchId: string;
  cycle: number;
  lastSeq: number;
  status: 'live' | 'innings_break' | 'completed';
  currentInnings: 1 | 2;
  oversPerInnings: number;
  target: number | null;
  requiredRuns: number | null;
  requiredBalls: number | null;
  requiredRunRate: number | null;
  resultText: string | null;
  currentOver: number; // 1-based over currently in progress or about to start
  currentOverLegalBalls: number; // 0..5
  currentOverStarted: boolean; // true if >=1 delivery bowled in currentOver
  nextPredictableOver: number;
  canPredictNextOver: boolean;
  recentBalls: BallEvent[];
  innings: InningsScorecard[];
  partnershipRuns: number;
  partnershipBalls: number;
  updatedAt: string;
}

export interface MatchSummary {
  id: string;
  title: string;
  shortTitle: string;
  series: string;
  venue: string;
  teamA: string;
  teamAShort: string;
  teamB: string;
  teamBShort: string;
  oversPerInnings: number;
  toss: string;
  bannerUrl: string;
  autoSimulate: boolean;
  status: 'live' | 'innings_break' | 'completed';
  currentInnings: 1 | 2;
  cycle: number;
  lastSeq: number;
  scoreLine: string;
  oversLine: string;
  subLine: string;
}

export interface PredictionRecord {
  id: string;
  matchId: string;
  cycle: number;
  userId: string;
  userName: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  points: number | null;
  status: 'pending' | 'scored';
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exactHits: number;
  adjacentHits: number;
  totalPredictions: number;
  pendingPredictions: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: string;
}

export interface InningsSummaryRecord {
  id: string;
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  battingTeam: string;
  scoreText: string;
  headline: string;
  highlights: string[];
  source: AiSource;
  createdAt: string;
}

export interface AskResponse {
  answer: string;
  refusal: boolean;
  groundedFacts: string[];
  source: AiSource;
  askedAt: string;
}
