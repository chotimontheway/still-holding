// The database: a copy of public chain data, plus X posts and push subscriptions. It holds no amount of a caller.
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value) WITHOUT ROWID;

  CREATE TABLE IF NOT EXISTS tokens (
    confidential TEXT PRIMARY KEY, address TEXT NOT NULL, creator TEXT NOT NULL, supply_units TEXT NOT NULL,
    name TEXT NOT NULL, symbol TEXT NOT NULL, created_at INTEGER NOT NULL
  ) WITHOUT ROWID;

  -- What getCall says, read again while a call runs. state: CallVault.State. 0 in a time means "not yet".
  CREATE TABLE IF NOT EXISTS calls (
    id INTEGER PRIMARY KEY, caller TEXT NOT NULL, token TEXT NOT NULL, level INTEGER NOT NULL, min_units TEXT NOT NULL,
    locked_at INTEGER NOT NULL, deadline INTEGER NOT NULL, notice INTEGER NOT NULL, state INTEGER NOT NULL,
    exit_at INTEGER NOT NULL, answered_at INTEGER NOT NULL, viewer TEXT,
    had_usdc INTEGER,            -- 1: the wallet held encrypted USDC before our first block. NULL: not read yet
    price_e12 TEXT               -- the lowest price around the lock, '0': there was none. NULL: not read yet
  );
  CREATE INDEX IF NOT EXISTS calls_by_caller ON calls (caller);

  -- Vault events, the timeline of a call.
  CREATE TABLE IF NOT EXISTS events (
    block INTEGER NOT NULL, log_index INTEGER NOT NULL, tx TEXT NOT NULL, at INTEGER NOT NULL,
    call_id INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT,
    PRIMARY KEY (block, log_index)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS events_by_call ON events (call_id, block, log_index);

  -- Transfers of confidential tokens. units is only known for public conversions: in (no sender) and out (no receiver).
  CREATE TABLE IF NOT EXISTS moves (
    block INTEGER NOT NULL, log_index INTEGER NOT NULL, at INTEGER NOT NULL, token TEXT NOT NULL,
    sender TEXT, receiver TEXT, units TEXT,
    request TEXT UNIQUE,         -- the number of a conversion back, its units arrive with a later event
    PRIMARY KEY (block, log_index)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS moves_by_receiver ON moves (receiver, token);
  CREATE INDEX IF NOT EXISTS moves_by_sender ON moves (sender, token);

  -- Buys at the private desk. max_units is the most that one order could bring.
  CREATE TABLE IF NOT EXISTS orders (
    block INTEGER NOT NULL, log_index INTEGER NOT NULL, buyer TEXT NOT NULL, token TEXT NOT NULL,
    price_e12 TEXT NOT NULL, max_units TEXT NOT NULL,
    PRIMARY KEY (block, log_index)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS orders_by_buyer ON orders (buyer, token);

  -- Posts on X. kind: 'claim' links the call to the account, 'first' is an older post about the token.
  CREATE TABLE IF NOT EXISTS posts (
    call_id INTEGER NOT NULL, kind TEXT NOT NULL, handle TEXT NOT NULL COLLATE NOCASE, url TEXT NOT NULL,
    posted_at INTEGER NOT NULL, confirmed_at INTEGER NOT NULL, checked_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (call_id, kind)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS posts_by_handle ON posts (handle);

  CREATE TABLE IF NOT EXISTS follows (
    call_id INTEGER NOT NULL, endpoint TEXT NOT NULL, keys TEXT NOT NULL,
    PRIMARY KEY (call_id, endpoint)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS follows_by_endpoint ON follows (endpoint);
  -- One row for each call, status and browser, so nobody hears the same thing twice. next_try NULL: finished.
  CREATE TABLE IF NOT EXISTS notices (
    call_id INTEGER NOT NULL, status TEXT NOT NULL, endpoint TEXT NOT NULL, keys TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0, next_try INTEGER,
    PRIMARY KEY (call_id, status, endpoint)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS notices_waiting ON notices (next_try) WHERE next_try IS NOT NULL;
`;

/** One file for each deployment. Call numbers start again at 1 in a new vault, so two must never share a file. */
export const fileOf = ({ vault, factory, desk }) =>
  `${createHash('sha256').update([vault, factory, desk].join().toLowerCase()).digest('hex').slice(0, 16)}.db`;

/** @param {string} file a path, or ':memory:' in tests */
export function openStore(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; ${SCHEMA}`);

  const prepared = new Map();
  const query = (sql) => {
    if (!prepared.has(sql)) prepared.set(sql, db.prepare(sql));
    return prepared.get(sql);
  };
  const store = {
    all: (sql, ...values) => query(sql).all(...values),
    one: (sql, ...values) => query(sql).get(...values),
    run: (sql, ...values) => query(sql).run(...values).changes,

    /** Everything in `work` is saved, or nothing. `work` must not wait for anything. */
    transaction(work) {
      db.exec('BEGIN IMMEDIATE');
      try {
        work();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    meta: (name) => store.one('SELECT value FROM meta WHERE name = ?', name)?.value ?? null,
    setMeta: (name, value) => store.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', name, value),

    /** The block that the stored states belong to: {block, time}, or null before the first read. */
    head() {
      const time = store.meta('time');
      return time === null ? null : { block: store.meta('block'), time };
    },

    close: () => db.close(),
  };
  return store;
}
