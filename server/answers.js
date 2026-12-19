// Turns database rows into the answers of the API. Every status is the one at `asOf`, the time of the last block we read.
import { getAddress, isAddress } from 'viem';
import { ADDR } from '../shared/chain.js';
import { codeOf } from '../shared/claim.js';
import { ceilDiv } from '../shared/format.js';
import { ceilingOf } from '../shared/range.js';
import { linkUntil, neededUnits, statusAt } from '../shared/status.js';

const PAGE = 20, PROFILE = 100; // calls in one answer
const MOMENTS = 50; // how many later events of a wallet are looked at for the ceiling of one call
const NEAR = 100; // blocks. Events are read right after the states, so they may be one round behind.
const GROUPS = { exits: 0, holding: 1, ended: 2 };
const OPENED = new Set(['Holding', 'ExitAnnounced', 'Broken', 'Kept']);
const C_USDC = getAddress(ADDR.cUsdc), VAULT = getAddress(ADDR.vault), DESK = getAddress(ADDR.desk);

/** A call with its token, its two posts, and the first time that this wallet was linked to the same X account. */
const SELECT_CALL = `
  SELECT calls.*, tokens.*,
    claim.handle, claim.url AS claim_url, claim.posted_at AS claim_posted, claim.confirmed_at, claim.deleted,
    first.url AS first_url, first.posted_at AS first_posted,
    (SELECT min(confirmed_at) FROM posts JOIN calls AS other ON other.id = call_id
     WHERE kind = 'claim' AND handle = claim.handle AND other.caller = calls.caller) AS linked_at
  FROM calls JOIN tokens ON confidential = token
  LEFT JOIN posts AS claim ON claim.call_id = calls.id AND claim.kind = 'claim'
  LEFT JOIN posts AS first ON first.call_id = calls.id AND first.kind = 'first'`;

const toToken = (row) => ({
  address: row.address, confidential: row.confidential, name: row.name, symbol: row.symbol, creator: row.creator, supplyUnits: row.supply_units,
});
/** Moves of confidential tokens: only public conversions have a known number. */
const sum = (moves) => String(moves.reduce((total, { units }) => total + BigInt(units ?? 0), 0n));
const isPublic = ({ sender, units }) => sender === null && units !== null;

const rowTimes = (row) => ({ state: row.state, lockedAt: row.locked_at, deadline: row.deadline, exitAt: row.exit_at, notice: row.notice });

/** Linked too late to prove anything? The wallet counts, not the call: after the first link all its calls are listed. */
const isLate = (row, linkedAt) => linkedAt > linkUntil(rowTimes(row));

/** What the minimum was worth, in USDC units. null: no price, or not read yet. */
const valueOf = (row) => (Number(row.price_e12) ? String(BigInt(row.min_units) * BigInt(row.price_e12) / 10n ** 12n) : null);

export function toCall(row, now) {
  return {
    id: row.id,
    status: statusAt(rowTimes(row), now),
    caller: row.caller,
    token: toToken(row),
    level: row.level, minUnits: row.min_units,
    lockedAt: row.locked_at, deadline: row.deadline, exitAt: row.exit_at, notice: row.notice, answeredAt: row.answered_at,
    viewer: row.viewer, valueUsd: valueOf(row),
    byCreator: row.caller === row.creator,
    x: row.handle && {
      handle: row.handle, postUrl: row.claim_url, postedAt: row.claim_posted, confirmedAt: row.confirmed_at,
      late: isLate(row, row.linked_at), deleted: Boolean(row.deleted),
    },
    firstPost: row.first_url && { postUrl: row.first_url, postedAt: row.first_posted },
  };
}

export function createAnswers(store) {
  const findRow = (id) => store.one(`${SELECT_CALL} WHERE calls.id = ?`, id);

  /** Open calls only. Exits: soonest first. Holding and ended: newest first. A cursor is the place of the last row. */
  function list({ filter, cursor }) {
    const asOf = store.head().time;
    const listed = `
      WITH timed AS (
        SELECT id, locked_at, deadline, exit_at, CASE WHEN exit_at > ?1 THEN 0 WHEN exit_at = 0 AND deadline > ?1 THEN 1 ELSE 2 END AS part
        FROM calls WHERE state = 2
      ), listed AS (
        SELECT id, part, CASE part WHEN 0 THEN exit_at WHEN 1 THEN -locked_at ELSE -iif(exit_at, exit_at, deadline) END AS place FROM timed
      )`;
    const part = filter === 'all' ? null : GROUPS[filter];
    const [afterPart, afterPlace, afterId] = cursor ?? [-1, 0, 0];
    const places = store.all(
      `${listed} SELECT * FROM listed WHERE (?2 IS NULL OR part = ?2) AND (part, place, id) > (?3, ?4, ?5) ORDER BY part, place, id LIMIT ?6`,
      asOf, part, afterPart, afterPlace, afterId, PAGE + 1);
    const page = places.slice(0, PAGE), last = page.at(-1);
    const sizes = Object.fromEntries(store.all(`${listed} SELECT part, count(*) AS size FROM listed GROUP BY part`, asOf).map((row) => [row.part, row.size]));
    return {
      asOf,
      calls: page.map(({ id }) => toCall(findRow(id), asOf)),
      next: places.length > PAGE ? `${last.part}.${last.place}.${last.id}` : null,
      counts: Object.fromEntries(Object.entries(GROUPS).map(([name, n]) => [name, sizes[n] ?? 0])),
    };
  }

  function one(id) {
    const row = findRow(id), asOf = store.head().time;
    if (!row) return null;
    const call = toCall(row, asOf);
    return {
      asOf, call, timeline: timelineOf(row, call, asOf), range: rangeInputs(row, call.status),
      code: codeOf(id, row.caller),
      valueUsd: call.valueUsd,
      tokenCreatedAt: row.created_at,
    };
  }

  function timelineOf(row, call, asOf) {
    const entries = store.all('SELECT kind, at, tx, data FROM events WHERE call_id = ? ORDER BY block, log_index', row.id)
      .map(({ data, ...entry }) => ({ ...entry, ...(data && { data: JSON.parse(data) }) }));
    // What getCall already says, but whose event has not been read yet.
    const add = (kind, at, data) => {
      if (!entries.some((entry) => entry.kind === kind)) entries.push({ kind, at, tx: null, ...(data && { data }) });
    };
    add('locked', row.locked_at);
    if (row.answered_at) add(call.status === 'NotOpened' ? 'notOpened' : 'opened', row.answered_at);
    if (row.exit_at) add('exit', row.exit_at - row.notice, { exitAt: row.exit_at });
    if (call.status === 'Broken') add('broken', row.exit_at);
    if (call.status === 'Kept') add('kept', row.deadline);
    if (call.x) add('xPost', call.x.postedAt, call.x);
    if (call.firstPost) add('firstPost', call.firstPost.postedAt, call.firstPost);
    return entries.sort((a, b) => a.at - b.at);
  }

  /** The inputs of `rangeOf` for a call. */
  function rangeInputs(row, status) {
    const lock = store.one("SELECT block, log_index FROM events WHERE call_id = ? AND kind = 'locked'", row.id);
    const before = lock && [lock.block, lock.log_index], past = pastOf(row.caller, row.token);
    return {
      min: OPENED.has(status) ? row.min_units : null,
      ...sources(past, { hadUsdc: row.had_usdc !== 0, before, time: row.locked_at, callId: row.id }),
      laterCeiling: before ? laterCeiling(row, before, past) : null,
      // No proof of anything: what stayed in the wallet after the lock is hidden, so converted tokens may be older ones.
      convertedAfterWithdrawal: sum(convertedAfterWithdrawal(row)),
    };
  }

  /** The same for a lock of this wallet that would start now. null when we do not know the token. */
  function rangeNow(wallet, token, hadUsdc) {
    const { block, time } = store.head(), known = store.one('SELECT confidential FROM tokens WHERE lower(confidential) = lower(?)', token);
    const isRead = (store.meta('events') ?? 0) > block - NEAR;
    return known && { asOf: time, range: { min: null, ...sources(pastOf(getAddress(wallet), known.confidential), { hadUsdc, before: isRead && [block + 1, 0], time }) } };
  }

  /** Everything public that happened to one token and to the USDC of a wallet. Read once, then asked about many moments. */
  function pastOf(wallet, token) {
    const incoming = (asset) => store.all('SELECT block, log_index, sender, units FROM moves WHERE receiver = ? AND token = ?', wallet, asset);
    const convertedBack = (asset) => store.all('SELECT block, log_index, units FROM moves WHERE sender = ? AND token = ? AND request IS NOT NULL', wallet, asset);
    return {
      tokens: incoming(token), usdc: incoming(C_USDC), tokensBack: convertedBack(token), usdcBack: convertedBack(C_USDC),
      orders: store.all('SELECT block, log_index, price_e12, max_units FROM orders WHERE buyer = ? AND token = ? ORDER BY block, log_index', wallet, token),
      calls: store.all(
        `SELECT id, min_units, iif(exit_at, exit_at, deadline) AS until, lock.block, lock.log_index,
           (SELECT min(at) FROM events AS out WHERE out.call_id = id AND out.kind = 'withdrawal') AS touched_at
         FROM calls JOIN events AS lock ON lock.call_id = id AND lock.kind = 'locked' WHERE caller = ? AND token = ? AND state = 2`, wallet, token),
    };
  }

  /**
   * How much could be in a wallet at one moment, from public data only: what came in, what publicly left, and what its
   * other calls (not `callId`) kept locked.
   * `before`: block and log index. Without it the history is not read yet, so tokens may have come from anywhere.
   */
  function sources(past, { hadUsdc, before, time, callId = 0 }) {
    const [block, index] = before || [0, 0];
    const earlier = (rows) => rows.filter((row) => row.block < block || (row.block === block && row.log_index < index));
    // Another call holds 1.25 times its minimum, after a withdrawal at least the minimum, and after its end nothing for sure.
    const otherCalls = earlier(past.calls).filter(({ id, until }) => id !== callId && until > time)
      .map((call) => ({ units: call.touched_at !== null && call.touched_at <= time ? call.min_units : neededUnits(call.min_units) }));
    const tokens = earlier(past.tokens), usdc = earlier(past.usdc), orders = earlier(past.orders);
    const prices = orders.map((order) => BigInt(order.price_e12)).sort((a, b) => (a < b ? -1 : 1));
    return {
      isRead: Boolean(before),
      orders: orders.map((order) => ({ maxTokens: order.max_units })),
      usdcFromElsewhere: hadUsdc || !usdc.every(isPublic),
      publicUsdcWrapped: sum(usdc.filter(isPublic)),
      publicUsdcUnwrapped: sum(earlier(past.usdcBack)),
      lowestBuyPriceE12: prices.length ? String(prices[0]) : null,
      tokensFromElsewhere: !before || !tokens.every((move) => isPublic(move) || move.sender === DESK || move.sender === VAULT),
      publicTokensWrapped: sum(tokens.filter(isPublic)),
      publicTokensUnwrapped: sum(earlier(past.tokensBack)),
      lockedElsewhere: sum(otherCalls),
    };
  }

  /**
   * While a call runs, its tokens are part of everything the wallet has. So each time the wallet publicly converts tokens
   * or USDC back, or locks some in another call, less is left that can be in this one. The lowest such limit, or null.
   */
  function laterCeiling(row, lock, past) {
    const moments = store.all(
      `SELECT block, log_index, at FROM moves
       WHERE sender = ?1 AND token IN (?2, ?6) AND request IS NOT NULL AND at < ?3 AND (block, log_index) > (?4, ?5)
       UNION ALL
       SELECT block, log_index, at FROM events JOIN calls ON id = call_id AND kind = 'locked'
       WHERE caller = ?1 AND token = ?2 AND state = 2 AND at < ?3 AND (block, log_index) > (?4, ?5)
       ORDER BY block DESC, log_index DESC LIMIT ${MOMENTS}`,
      row.caller, row.token, row.exit_at || row.deadline, ...lock, C_USDC);
    const taken = store.one("SELECT block, log_index FROM events WHERE call_id = ? AND kind = 'withdrawal' ORDER BY block, log_index LIMIT 1", row.id);
    let lowest = null;
    for (const { block, log_index: index, at } of moments) {
      const most = ceilingOf(sources(past, { hadUsdc: row.had_usdc !== 0, before: [block, index + 1], time: at, callId: row.id }));
      if (most === null) continue;
      // After a withdrawal up to a fifth may be gone, so what is left can be 80% of the start.
      const isWhole = !taken || taken.block > block || (taken.block === block && taken.log_index > index);
      const atStart = isWhole ? most : ceilDiv(most * 5n, 4n);
      if (lowest === null || atStart < lowest) lowest = atStart;
    }
    return lowest === null ? null : String(lowest);
  }

  /** Public conversions back to normal tokens, after the first withdrawal and before the call ended. */
  const convertedAfterWithdrawal = (row) => store.all(
    `SELECT units FROM moves WHERE sender = ? AND token = ? AND request IS NOT NULL AND at < ?
     AND (block, log_index) > (SELECT block, log_index FROM events WHERE call_id = ? AND kind = 'withdrawal' ORDER BY block, log_index LIMIT 1)`,
    row.caller, row.token, row.exit_at || row.deadline, row.id);

  /**
   * The calls of a wallet, or of all wallets that an X account was linked to. `key` is an address or a handle.
   * The counts are about all of them, `calls` holds the newest. longestKept: seconds, of the calls counted as kept.
   */
  function caller(key) {
    const asOf = store.head().time;
    const wallet = isAddress(key, { strict: false }) ? getAddress(key) : null;
    const links = store.all(
      `SELECT caller, handle, min(confirmed_at) AS at FROM posts JOIN calls ON id = call_id
       WHERE kind = 'claim' AND ${wallet ? 'caller' : 'handle'} = ? GROUP BY caller ORDER BY at`, wallet ?? key);
    const linkedAt = new Map(links.map((link) => [link.caller, link.at]));
    const wallets = wallet ? [wallet] : [...linkedAt.keys()];

    const rows = wallets.flatMap((address) => store.all('SELECT * FROM calls WHERE caller = ?', address)).sort((a, b) => b.id - a.id);
    const counts = { kept: 0, open: 0, broken: 0, late: 0, notOpened: 0 };
    let longestKept = 0;
    for (const row of rows) {
      const status = statusAt(rowTimes(row), asOf);
      if (status === 'NotOpened' || status === 'TakenBack') counts.notOpened++;
      else if (status === 'Broken') counts.broken++; // a broken call counts however late the link came
      else if (status !== 'Checking') {
        if (linkedAt.has(row.caller) && isLate(row, linkedAt.get(row.caller))) counts.late++;
        else if (status === 'Kept') {
          counts.kept++;
          longestKept = Math.max(longestKept, row.deadline - row.locked_at);
        } else counts.open++;
      }
    }
    return {
      asOf, key, handle: links[0]?.handle ?? null, wallets, confirmedAt: links[0]?.at ?? null, counts, longestKept,
      calls: rows.slice(0, PROFILE).map(({ id }) => toCall(findRow(id), asOf)),
    };
  }

  /** Tokens that have an encrypted version, by name, symbol or address. */
  const tokens = (query) => store.all(
    `SELECT * FROM tokens WHERE instr(lower(name), lower(?1)) OR instr(lower(symbol), lower(?1)) OR lower(address) = lower(?1)
     OR lower(confidential) = lower(?1) ORDER BY created_at DESC LIMIT 20`, query).map(toToken);

  return { list, one, caller, tokens, findRow, rangeNow };
}
