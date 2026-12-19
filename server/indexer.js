// Copies public chain data into the database.
// What a call IS comes from getCall at a finalized block. Events only add its history and where the tokens came from,
// because a public node can refuse a range or answer an old one with nothing.
import { getAddress, parseAbiItem, parseEventLogs, zeroAddress, zeroHash } from 'viem';
import { ABI, ADDR, FEED_BLOCK, START_BLOCK } from '../shared/chain.js';
import { HISTORY_CHUNK, isForgotten, pastReader, stillHas } from './history.js';
import { brief, log, refusal } from './rpc.js';
import { TOKEN_RATE, describeToken } from './tokens.js';

const CHUNK = 5_000; // the public node refuses more than 10,000 blocks at once on some of its machines
const CHUNKS_PER_ROUND = 40, SLOW_MS = 10_000; // the states stay fresh while a long gap is being read
const OVERLAP = 200; // blocks read again near the newest one, in case a machine behind the node answered too early
const REWIND_PAUSE = 6 * 3600;
const ASK_AGAIN = 120; // seconds, after an old block could not be read
const ONE_HOUR = 8_000; // blocks
const OPEN = 2; // CallVault.State.Open

const USDC = getAddress(ADDR.usdc), C_USDC = getAddress(ADDR.cUsdc), VAULT = getAddress(ADDR.vault), DESK = getAddress(ADDR.desk);
const TRANSFER = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
const orNull = (address) => (address === zeroAddress ? null : address);

/** Vault events by name: the timeline kind, and what else to keep. */
const KINDS = {
  CallLocked: ['locked'],
  CallOpened: ['opened'],
  CallNotOpened: ['notOpened'],
  CallTakenBack: ['takenBack'],
  WithdrawalMade: ['withdrawal', ({ beforeEnd }) => ({ beforeEnd })],
  ExitAnnounced: ['exit', ({ exitAt }) => ({ exitAt })],
  ViewerAllowed: ['viewer', ({ viewer }) => ({ viewer })],
};

/** Encrypted USDC is older than our contracts. A wallet that held some when we started has money of unknown source. */
export const hadUsdc = async (past, wallet) => zeroHash !== await past((node) => node.readContract({
  address: C_USDC, abi: ABI.confidential, functionName: 'confidentialBalanceOf', args: [wallet], blockNumber: START_BLOCK,
}));

/**
 * @param {{client: import('viem').PublicClient, history?: import('viem').PublicClient, store: object,
 *   deskTerms: () => Promise<{cToken: string, capUnits: string}>}} parts history: the node for blocks that `client` has forgotten
 * @returns {{round: () => Promise<boolean>, readPast: () => Promise<void>, isWaiting: () => boolean}}
 *   round reads everything new, false when there is no newer block. readPast looks up what needs an old block.
 */
export function createIndexer({ client, history, store, deskTerms }) {
  const past = pastReader(client, history);

  async function round() {
    const block = await client.getBlock({ blockTag: 'finalized' });
    const now = { block: Number(block.number), time: Number(block.timestamp) };
    if (now.block <= (store.head()?.block ?? 0)) return false;
    await readCalls(now);
    if (await readEvents(now.block)) rewindAfterGap(now);
    return true;
  }

  // ---- calls ----

  async function readCalls(now) {
    const vault = { address: ADDR.vault, abi: ABI.vault };
    const read = (...contracts) => client.multicall({ allowFailure: false, blockNumber: BigInt(now.block), batchSize: 16_384, contracts });
    const getCall = (id) => ({ ...vault, functionName: 'getCall', args: [BigInt(id)] });

    const known = store.one('SELECT max(id) AS id FROM calls').id ?? 0;
    const before = store.head()?.time ?? 0;
    // Only these can still change: a check without an answer, and an open call that the clock has not ended.
    const ids = store.all(
      'SELECT id FROM calls WHERE state = 1 OR (state = ? AND deadline > ? AND (exit_at = 0 OR exit_at > ?))', OPEN, before, before,
    ).map(({ id }) => id);
    const [count, ...calls] = await read({ ...vault, functionName: 'callCount' }, ...ids.map(getCall));

    const created = Array.from({ length: Number(count) - known }, (_, i) => known + 1 + i);
    if (created.length) calls.push(...await read(...created.map(getCall)));
    const rows = [...ids, ...created].map((id, i) => ({ id, ...calls[i] }));
    await learnTokens(rows.map((call) => call.token));

    store.transaction(() => {
      for (const call of rows) {
        store.run(
          `INSERT INTO calls VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
           ON CONFLICT (id) DO UPDATE SET state = excluded.state, exit_at = excluded.exit_at, answered_at = excluded.answered_at, viewer = excluded.viewer`,
          call.id, call.caller, call.token, call.level, String(call.minUnits), call.lockedAt, call.deadline, call.notice, call.state,
          call.exitAt, call.answeredAt, orNull(call.viewer),
        );
      }
      store.setMeta('block', now.block);
      store.setMeta('time', now.time);
    });
  }

  async function learnTokens(list) {
    for (const confidential of new Set(list)) {
      if (store.one('SELECT 1 FROM tokens WHERE confidential = ?', confidential)) continue;
      const info = await client.readContract({ address: ADDR.factory, abi: ABI.factory, functionName: 'infoOf', args: [confidential] });
      const token = await describeToken(client, past, info.underlying, info.creator, info.supplyUnits);
      store.run('INSERT OR IGNORE INTO tokens VALUES (?, ?, ?, ?, ?, ?, ?)',
        confidential, token.address, token.creator, token.supplyUnits, token.name, token.symbol, token.createdAt);
    }
  }

  const askAt = new Map(); // a fact that could not be read -> when to ask again

  /** One fact that cannot be read must not hold back the others. health.js reports it when it stays missing. */
  async function learn(what, read) {
    const now = store.head()?.time ?? 0;
    if (askAt.get(what) > now) return;
    try {
      await read();
      askAt.delete(what);
    } catch (error) {
      askAt.set(what, now + ASK_AGAIN);
      log(`${what} could not be read:`, brief(error));
    }
  }

  /** Two facts from old blocks. They have their own loop, because reading them can be slow. */
  async function readPast() {
    // The first one belongs to the wallet, so an older call of the same wallet knows it already.
    store.run('UPDATE calls SET had_usdc = (SELECT max(had_usdc) FROM calls AS older WHERE older.caller = calls.caller) WHERE had_usdc IS NULL');
    for (const { caller } of store.all('SELECT DISTINCT caller FROM calls WHERE had_usdc IS NULL')) {
      await learn(`the old USDC of ${caller}`, async () => {
        store.run('UPDATE calls SET had_usdc = ? WHERE caller = ?', Number(await hadUsdc(past, caller)), caller);
      });
    }
    // What the minimum was worth. The caller picks the blocks of the lock and of the answer and could push the price there
    // for a moment, so the lowest of three counts: an hour before the lock, right before it, and when the call opened.
    const opened = store.all(
      `SELECT id, address, locked.block AS locked, opened.block AS opened FROM calls JOIN tokens ON confidential = token
       JOIN events AS locked ON locked.call_id = id AND locked.kind = 'locked'
       JOIN events AS opened ON opened.call_id = id AND opened.kind = 'opened' WHERE price_e12 IS NULL`);
    for (const { id, address, locked, opened: answered } of opened) {
      await learn(`the price for call ${id}`, async () => {
        const prices = await Promise.all([Math.max(locked - ONE_HOUR, Number(FEED_BLOCK)), locked - 1, answered].map((block) => priceAt(address, block)));
        const lowest = prices.filter(Boolean).reduce((a, b) => (b < a ? b : a), prices.find(Boolean) ?? 0n);
        store.run('UPDATE calls SET price_e12 = ? WHERE id = ?', String(lowest), id);
      });
    }
  }

  /** 0 when the token had no price then, or did not exist. */
  const priceAt = (token, block) => past((node) => node.readContract({
    address: ADDR.feed, abi: ABI.feed, functionName: 'spotE12', args: [token], blockNumber: BigInt(block),
  })).catch((error) => { if (refusal(error) === null) throw error; return 0n; });

  // ---- events ----

  /** Reads events up to a block, saving as it goes. True when it got there in this round. */
  async function readEvents(target) {
    const start = Number(START_BLOCK), next = (store.meta('events') ?? start - 1) + 1, began = Date.now();
    let from = Math.max(start, next > target - CHUNK ? next - OVERLAP : next);
    for (let n = 0; n < CHUNKS_PER_ROUND && from <= target; n++) {
      let to = Math.min(from + CHUNK - 1, target), node = client, save;
      try {
        if (history && from < target - ONE_HOUR) await stillHas(node, from);
        save = await readChunk(node, from, to);
      } catch (error) {
        if (!history || !isForgotten(error)) throw error;
        [node, to] = [history, Math.min(from + HISTORY_CHUNK - 1, to)];
        save = await readChunk(node, from, to);
      }
      store.transaction(() => {
        save();
        store.setMeta('events', to);
      });
      from = to + 1;
      if (node === history && Date.now() - began > SLOW_MS) break;
    }
    return from > target;
  }

  /** @returns {Promise<() => void>} writes the rows of these blocks */
  async function readChunk(node, from, to) {
    const range = { fromBlock: BigInt(from), toBlock: BigInt(to), strict: true };
    const tokens = store.all('SELECT confidential, address FROM tokens');
    const wrappers = new Set([C_USDC, ...tokens.map((token) => token.confidential)]);

    const raw = await node.getLogs({ ...range, address: [ADDR.vault, ADDR.factory, ADDR.desk, ...wrappers] });
    const of = (address, abi) => parseEventLogs({ abi, logs: raw.filter((entry) => getAddress(entry.address) === getAddress(address)) });

    const created = of(ADDR.factory, ABI.factory).map(({ args }) => args.confidential);
    if (created.some((confidential) => !wrappers.has(confidential))) {
      await learnTokens(created);
      return readChunk(node, from, to); // again, now with the events of the new tokens
    }
    const payments = raw.length ? await node.getLogs({
      ...range, address: [USDC, ...tokens.map((token) => token.address)], event: TRANSFER, args: { to: [...wrappers] },
    }) : [];
    const bought = of(ADDR.desk, ABI.desk).filter(({ eventName }) => eventName === 'Bought');
    const terms = bought.length ? await deskTerms() : null;
    const timeOf = await blockTimes(raw);

    return () => {
      for (const { eventName, args, blockNumber, logIndex, transactionHash } of of(ADDR.vault, ABI.vault)) {
        const [kind, detail] = KINDS[eventName];
        store.run('INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?, ?, ?, ?)', Number(blockNumber), logIndex, transactionHash,
          timeOf(blockNumber), Number(args.id), kind, detail ? JSON.stringify(detail(args)) : null);
        // A viewer can still be let in after the end, when getCall is no longer read again.
        if (kind === 'viewer') store.run('UPDATE calls SET viewer = ? WHERE id = ?', args.viewer, Number(args.id));
      }
      for (const { args, blockNumber, logIndex } of bought) {
        store.run('INSERT OR IGNORE INTO orders VALUES (?, ?, ?, ?, ?, ?)',
          Number(blockNumber), logIndex, args.buyer, terms.cToken, String(args.priceE12), terms.capUnits);
      }
      for (const token of wrappers) saveMoves(token, of(token, ABI.confidential), payments, timeOf);
    };
  }

  function saveMoves(token, entries, payments, timeOf) {
    const rate = token === C_USDC ? 1n : TOKEN_RATE;
    for (const { eventName, args, blockNumber, logIndex, transactionHash } of entries) {
      if (eventName === 'UnwrapFinalized') {
        store.run('UPDATE moves SET units = ? WHERE request = ?', String(args.cleartextAmount), args.unwrapRequestId);
      }
      if (eventName !== 'ConfidentialTransfer') continue;
      // A conversion in: the public payment comes right before it, in the same transaction.
      const paid = args.from === zeroAddress && payments.findLast((payment) =>
        payment.transactionHash === transactionHash && payment.args.to === token && payment.logIndex < logIndex);
      store.run('INSERT OR IGNORE INTO moves VALUES (?, ?, ?, ?, ?, ?, ?, ?)', Number(blockNumber), logIndex, timeOf(blockNumber), token,
        orNull(args.from), orNull(args.to), paid ? String(paid.args.value / rate) : null, args.to === zeroAddress ? args.amount : null);
    }
  }

  /** Most nodes put the time into each event. For the others the blocks are read. */
  async function blockTimes(entries) {
    const times = new Map(entries.map((entry) => [entry.blockNumber, entry.blockTimestamp]));
    for (const [blockNumber, time] of times) {
      if (time === undefined) times.set(blockNumber, (await past((node) => node.getBlock({ blockNumber }))).timestamp);
    }
    return (blockNumber) => Number(times.get(blockNumber));
  }

  /**
   * The state of a call says which events must exist. When one is missing, everything since the last event before that
   * call is read again. Nothing saved is lost.
   */
  function rewindAfterGap(now) {
    if (now.time - (store.meta('rewound') ?? 0) < REWIND_PAUSE) return;
    const has = (...kinds) => `EXISTS (SELECT 1 FROM events WHERE call_id = id AND kind IN ('${kinds.join("','")}'))`;
    const gap = store.one(
      `SELECT min(id) AS id, min(locked_at) AS since FROM calls WHERE NOT ${has('locked')} OR (answered_at > 0 AND NOT ${has('opened', 'notOpened')})
       OR (exit_at > 0 AND NOT ${has('exit')}) OR (state = 4 AND NOT ${has('takenBack')})`);
    if (gap.id === null) return;
    log(`events are missing for call ${gap.id}, reading them again`);
    const { block } = store.one('SELECT max(block) AS block FROM events WHERE at < ?', gap.since);
    store.setMeta('events', (block ?? Number(START_BLOCK)) - 1);
    store.setMeta('rewound', now.time);
  }

  /** Is somebody looking at a new call right now, waiting for its answer? */
  const isWaiting = () => Boolean(store.one('SELECT 1 FROM calls WHERE state = 1 AND locked_at > ?', (store.head()?.time ?? 0) - 120));

  return { round, readPast, isWaiting };
}
