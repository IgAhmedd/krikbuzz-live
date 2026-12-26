import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DB_PATH = process.env.DB_PATH?.trim()
  ? path.resolve(process.env.DB_PATH.trim())
  : path.resolve(process.cwd(), 'krikbuzz.db');

const DB_DIR = path.dirname(DB_PATH);
if (!fs.existsSync(DB_DIR)) {
  fs.mkdirSync(DB_DIR, { recursive: true });
}

export const db = new DatabaseSync(DB_PATH);

export function initDatabase(): void {
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('fan', 'admin')) DEFAULT 'fan',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      short_title TEXT NOT NULL,
      series TEXT NOT NULL,
      venue TEXT NOT NULL,
      team_a TEXT NOT NULL,
      team_a_short TEXT NOT NULL,
      team_b TEXT NOT NULL,
      team_b_short TEXT NOT NULL,
      overs_per_innings INTEGER NOT NULL,
      toss TEXT NOT NULL,
      banner_url TEXT NOT NULL,
      auto_simulate INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('live', 'innings_break', 'completed')) DEFAULT 'live',
      current_innings INTEGER NOT NULL DEFAULT 1,
      cycle INTEGER NOT NULL DEFAULT 1,
      last_seq INTEGER NOT NULL DEFAULT 0,
      target INTEGER,
      result_text TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS balls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL,
      cycle INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      innings INTEGER NOT NULL CHECK(innings IN (1, 2)),
      over_num INTEGER NOT NULL,
      ball_in_over INTEGER NOT NULL,
      over_label TEXT NOT NULL,
      batting_team TEXT NOT NULL,
      bowling_team TEXT NOT NULL,
      batter TEXT NOT NULL,
      non_striker TEXT NOT NULL,
      bowler TEXT NOT NULL,
      runs_off_bat INTEGER NOT NULL,
      extras INTEGER NOT NULL,
      extra_type TEXT NOT NULL,
      total_runs INTEGER NOT NULL,
      is_legal INTEGER NOT NULL,
      is_wicket INTEGER NOT NULL,
      wicket_kind TEXT,
      dismissed_batter TEXT,
      fielder TEXT,
      short_label TEXT NOT NULL,
      commentary TEXT NOT NULL,
      commentary_source TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      UNIQUE(match_id, seq),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
    CREATE INDEX IF NOT EXISTS idx_balls_match_cycle ON balls(match_id, cycle, seq);

    CREATE TABLE IF NOT EXISTS predictions (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      cycle INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      innings INTEGER NOT NULL CHECK(innings IN (1, 2)),
      over_num INTEGER NOT NULL,
      bucket TEXT NOT NULL CHECK(bucket IN ('0-5', '6-10', '11+')),
      actual_runs INTEGER,
      actual_bucket TEXT,
      points INTEGER,
      status TEXT NOT NULL CHECK(status IN ('pending', 'scored')) DEFAULT 'pending',
      created_at TEXT NOT NULL,
      UNIQUE(match_id, cycle, user_id, innings, over_num),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_predictions_match ON predictions(match_id, status);
    CREATE INDEX IF NOT EXISTS idx_predictions_user ON predictions(match_id, user_id);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      user_role TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_chat_match_time ON chat_messages(match_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS innings_summaries (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      cycle INTEGER NOT NULL,
      innings INTEGER NOT NULL CHECK(innings IN (1, 2)),
      batting_team TEXT NOT NULL,
      score_text TEXT NOT NULL,
      headline TEXT NOT NULL,
      highlights_json TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(match_id, cycle, innings),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );
  `);

  const now = new Date().toISOString();

  const insertMatch = db.prepare(`
    INSERT OR IGNORE INTO matches (
      id, title, short_title, series, venue,
      team_a, team_a_short, team_b, team_b_short,
      overs_per_innings, toss, banner_url, auto_simulate,
      status, current_innings, cycle, last_seq, target, result_text,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertMatch.run(
    'demo',
    'India vs Australia · T20 Live Demo',
    'IND vs AUS',
    'Bilateral T20 Series · Live Simulation',
    'Melbourne Cricket Ground',
    'India',
    'IND',
    'Australia',
    'AUS',
    6,
    'India won the toss and elected to bat',
    '/src/assets/images/stadium_night_hero_1798278263112.jpg',
    1,
    'live',
    1,
    1,
    0,
    null,
    null,
    now,
    now
  );

  insertMatch.run(
    'mi-csk',
    'Mumbai vs Chennai · Wankhede Classic',
    'MI vs CSK',
    'Premier T20 League · Match 24',
    'Wankhede Stadium, Mumbai',
    'Mumbai',
    'MI',
    'Chennai',
    'CSK',
    6,
    'Chennai won the toss and elected to bowl',
    '/src/assets/images/wankhede_evening_banner_1798278262639.jpg',
    0,
    'live',
    1,
    1,
    0,
    null,
    null,
    now,
    now
  );
}

export function withTransaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}
