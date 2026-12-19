import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ABI, ADDR } from '../shared/chain.js';
import { rangeOf } from '../shared/range.js';
import { createAnswers } from './answers.js';
import { createIndexer } from './indexer.js';
import { CALLER, C_TOKEN, C_USDC, DAY, DESK_TERMS, HOUR, M, START, STRANGER, USDC, TOKEN, emptyStore, fakeChain } from './testing.js';

function setup(chain = fakeChain(), store = emptyStore()) {
  const start = () => createIndexer({ client: chain.client, store, deskTerms: async () => DESK_TERMS });
  const s = { chain, store, start, indexer: start(), answers: createAnswers(store) };
  /** Lets some seconds pass, then reads what is new. */
  s.read = async (seconds = 1) => { chain.wait(seconds); await s.indexer.round(); await s.indexer.readPast(); };
  s.kinds = (id) => s.answers.one(id).timeline.map(({ kind }) => kind);
  s.status = (id) => s.answers.one(id).call.status;
  return s;
}

test('a call through its whole life, as the contract says it', async () => {
  const { chain, read, kinds, status, answers } = setup();
  const id = chain.lock();
  await read();
  assert.equal(status(id), 'Checking');
  chain.answer(id);
  await read();
  assert.equal(status(id), 'Holding');
  chain.withdraw(id);
  await read(10);
  chain.exit(id);
  await read(HOUR - 1);
  assert.equal(status(id), 'ExitAnnounced');
  await read(1);
  assert.equal(status(id), 'Broken');
  assert.deepEqual(kinds(id), ['locked', 'opened', 'withdrawal', 'exit', 'broken']);
  assert.equal(answers.one(id).valueUsd, String(4n * M), '1,000,000 tokens at 0.000004 USDC');
});

test('kept, and not opened', async () => {
  const { chain, read, kinds, status } = setup();
  const kept = chain.open(), refused = chain.lock();
  chain.answer(refused, false);
  await read(7 * DAY - 3);
  assert.equal(status(kept), 'Holding');
  await read(1);
  assert.equal(status(kept), 'Kept');
  assert.deepEqual(kinds(kept), ['locked', 'opened', 'kept']);
  assert.deepEqual(kinds(refused), ['locked', 'notOpened']);
});

test('events that are read twice are stored once', async () => {
  const { chain, read, store, kinds } = setup();
  chain.wrap(C_TOKEN, CALLER, 2_000_000n * M);
  const id = chain.open();
  for (let i = 0; i < 4; i++) await read(); // all inside the part that is read again each time
  store.setMeta('events', START - 1);
  await read();
  assert.deepEqual(kinds(id), ['locked', 'opened']);
  assert.equal(store.one('SELECT count(*) AS n FROM moves').n, 1);
});

test('a restart in the middle of a long gap goes on where it stopped', async () => {
  const s = setup();
  const first = s.chain.open();
  s.chain.wait(30_000);
  s.chain.withdraw(first);
  s.chain.wait(30_000);
  const getLogs = s.chain.client.getLogs;
  let left = 5; // the node dies after some ranges
  s.chain.client.getLogs = (query) => { if (left-- <= 0) throw new Error('the node is down'); return getLogs(query); };
  await assert.rejects(s.read());
  const saved = s.store.meta('events');
  assert.ok(saved > START && saved < s.chain.block);
  assert.equal(s.status(first), 'Holding', 'the state does not wait for the events');

  s.chain.client.getLogs = getLogs;
  s.chain.reads = 0;
  s.indexer = s.start();
  await s.read();
  assert.equal(s.store.meta('events'), s.chain.block);
  assert.ok(s.chain.reads < 26, 'it did not begin again');
  assert.deepEqual(s.kinds(first), ['locked', 'opened', 'withdrawal']);
});

test('a node that hides events: the state fills the gap, and all events are read again', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { chain, read, kinds, answers } = setup();
  chain.silent = true;
  chain.wrap(C_TOKEN, CALLER, 2_000_000n * M);
  const id = chain.open();
  chain.withdraw(id);
  chain.exit(id);
  await read();
  assert.deepEqual(answers.one(id).timeline.map(({ kind, tx }) => [kind, tx]), [['locked', null], ['opened', null], ['exit', null]]);
  assert.equal(rangeOf(answers.one(id).range).high, null, 'no ceiling while the history is unknown');

  chain.silent = false;
  await read(1_000); // far enough that the normal overlap does not reach it
  assert.ok(answers.one(id).timeline.every(({ tx }) => tx));
  assert.ok(kinds(id).includes('withdrawal'));
  assert.equal(rangeOf(answers.one(id).range).high, 2_000_000n * M);
});

test('a dead node changes nothing that is stored', async () => {
  const { chain, read, status } = setup();
  const id = chain.open();
  await read();
  chain.down = true;
  await assert.rejects(read());
  assert.equal(status(id), 'Holding');
  chain.down = false;
  await read();
  assert.equal(status(id), 'Holding');
});

test('a machine behind the node cannot turn the clock back', async () => {
  const { chain, indexer, read, store } = setup();
  await read(100);
  const { block } = store.head();
  chain.block -= 50;
  assert.equal(await indexer.round(), false);
  assert.equal(store.head().block, block);
});

// ---- where the tokens came from ----

const rangeAfter = async (prepare, after = () => {}) => {
  const s = setup();
  prepare(s.chain);
  s.chain.wait(5);
  const id = s.chain.open();
  after(s.chain, id);
  await s.read();
  return s.answers.one(id).range;
};

test('range: desk orders and the public deposit before the lock, nothing after it', async () => {
  const range = await rangeAfter(
    (chain) => { chain.wrap(C_USDC, CALLER, 303n * M); chain.buy(CALLER, 101_000_000n); },
    (chain) => { chain.buy(CALLER, 90_000_000n); chain.wrap(C_USDC, CALLER, 999n * M); chain.transfer(C_TOKEN, STRANGER, CALLER); },
  );
  assert.deepEqual(range, {
    min: String(1_000_000n * M), isRead: true, orders: [{ maxTokens: String(5_000_000n * M) }], usdcFromElsewhere: false, publicUsdcWrapped: String(303n * M), publicUsdcUnwrapped: '0',
    lowestBuyPriceE12: '101000000', tokensFromElsewhere: false, publicTokensWrapped: '0', publicTokensUnwrapped: '0', lockedElsewhere: '0',
    laterCeiling: null, convertedAfterWithdrawal: '0',
  });
  assert.equal(rangeOf(range).high, 3_000_000n * M);
});

test('range: hidden money and hidden tokens are noticed', async () => {
  assert.equal((await rangeAfter((chain) => chain.transfer(C_USDC, STRANGER, CALLER))).usdcFromElsewhere, true);
  assert.equal((await rangeAfter((chain) => chain.transfer(C_TOKEN, STRANGER, CALLER))).tokensFromElsewhere, true);
  assert.equal((await rangeAfter((chain) => { chain.oldUsdc = `0x${'1'.padStart(64, '0')}`; })).usdcFromElsewhere, true, 'a balance from before our first block');
  assert.equal((await rangeAfter((chain) => chain.transfer(C_TOKEN, null, CALLER))).tokensFromElsewhere, true, 'new tokens without a payment');
});

test('range for a lock that would start now: the same facts, and no ceiling while something is not known', async () => {
  const { chain, read, answers, store } = setup();
  const now = (wallet = CALLER.toLowerCase(), hadUsdc = false) => answers.rangeNow(wallet, C_TOKEN.toLowerCase(), hadUsdc);
  chain.emit(ADDR.factory, ABI.factory, 'ConfidentialTokenCreated', { underlying: TOKEN, confidential: C_TOKEN, creator: STRANGER, supplyUnits: M });
  chain.wrap(C_USDC, CALLER, 303n * M);
  chain.buy(CALLER, 101_000_000n);
  await read();
  const { asOf, range } = now();
  assert.equal(asOf, store.head().time);
  assert.equal(range.min, null);
  assert.equal(rangeOf({ ...range, min: M }).high, 3_000_000n * M);
  assert.equal(rangeOf({ ...now(CALLER, true).range, min: M }).high, 5_000_000n * M, 'older USDC: only the order limit is left');
  assert.deepEqual(now(STRANGER).range.orders, []);
  assert.equal(answers.rangeNow(CALLER, STRANGER, false), undefined, 'a token we do not know');

  store.setMeta('events', store.head().block - 5_000);
  assert.equal(now().range.tokensFromElsewhere, true, 'a gap in the history');
  chain.transfer(C_TOKEN, STRANGER, CALLER);
  await read();
  assert.equal(now().range.tokensFromElsewhere, true, 'a hidden transfer');
});

test('range: what was converted back before the lock is ruled out', async () => {
  const tokens = await rangeAfter((chain) => { chain.wrap(C_TOKEN, CALLER, 8_000_000n * M); chain.unwrap(C_TOKEN, CALLER, 6_000_000n * M); });
  assert.equal(rangeOf(tokens).high, 2_000_000n * M);
  // 1,000 USDC in, 700 back: at 0.0001 the rest buys at most 3,000,000.
  const usdc = await rangeAfter((chain) => { chain.wrap(C_USDC, CALLER, 1_000n * M); chain.buy(CALLER, 100_000_000n); chain.unwrap(C_USDC, CALLER, 700n * M); });
  assert.equal(rangeOf(usdc).high, 3_000_000n * M);
});

test('range: converting the rest back after the lock tells how much was locked', async () => {
  const wrapped = (chain) => chain.wrap(C_TOKEN, CALLER, 10_000_000n * M);
  assert.equal(rangeOf(await rangeAfter(wrapped, (chain) => chain.unwrap(C_TOKEN, CALLER, 7_000_000n * M))).high, 3_000_000n * M);
  // After a withdrawal the 2,400,000 that can be left are only 80% of the start.
  const afterSome = await rangeAfter(wrapped, (chain, id) => { chain.withdraw(id); chain.unwrap(C_TOKEN, CALLER, 7_600_000n * M); });
  assert.equal(rangeOf(afterSome).high, 3_000_000n * M);
  // 1,000 USDC in, one order, and 700 back after the lock: the order cost at most 300.
  const usdc = await rangeAfter((chain) => { chain.wrap(C_USDC, CALLER, 1_000n * M); chain.buy(CALLER, 100_000_000n); }, (chain) => chain.unwrap(C_USDC, CALLER, 700n * M));
  assert.equal(rangeOf(usdc).high, 3_000_000n * M);
  const afterMore = await rangeAfter(wrapped, (chain) => { chain.transfer(C_TOKEN, STRANGER, CALLER); chain.unwrap(C_TOKEN, CALLER, 7_000_000n * M); });
  assert.equal(rangeOf(afterMore).high, 10_000_000n * M, 'hidden tokens came in, so the later conversion says nothing');
  const afterEnd = await rangeAfter(wrapped, (chain) => { chain.wait(8 * DAY); chain.unwrap(C_TOKEN, CALLER, 9_000_000n * M); });
  assert.equal(rangeOf(afterEnd).high, 10_000_000n * M, 'after the end the tokens of the call may be among them');
});

test('range: what other open calls of the wallet hold for sure is ruled out, in both directions', async () => {
  const { chain, read, answers } = setup();
  chain.wrap(C_TOKEN, CALLER, 10_000_000n * M);
  chain.wait(5);
  const high = (id) => rangeOf(answers.one(id).range).high / M; // each open call holds at least 1,250,000
  const first = chain.open({ duration: DAY }), second = chain.open();
  chain.open({ caller: STRANGER });
  await read();
  assert.deepEqual([high(first), high(second)], [8_750_000n, 8_750_000n]);
  chain.wait(DAY);
  const third = chain.open();
  await read();
  assert.equal(high(third), 8_750_000n, 'the first one has ended');
  assert.equal(high(second), 8_750_000n, 'and the third one takes as much as the first one did');
  assert.equal(answers.rangeNow(CALLER, C_TOKEN, false).range.lockedElsewhere, String(2_500_000n * M));
  chain.withdraw(second);
  await read();
  assert.equal(answers.rangeNow(CALLER, C_TOKEN, false).range.lockedElsewhere, String(2_250_000n * M), 'after a withdrawal only the minimum is sure');
});

test('a price that was pushed up for the moment of the lock does not count', async () => {
  const { chain, read, answers } = setup();
  await read(10_000);
  const from = chain.block;
  chain.price = (block) => (block >= from ? 48_000_000n : 4_800_000n);
  const id = chain.open();
  await read();
  assert.equal(answers.one(id).call.valueUsd, '4800000');
});

test('range: two conversions in one transaction keep their own amounts', async () => {
  const range = await rangeAfter((chain) => { chain.wrap(C_TOKEN, CALLER, 3n * M, 77); chain.wrap(C_TOKEN, CALLER, 4n * M, 77); });
  assert.equal(range.publicTokensWrapped, String(7n * M));
});

test('range: a payment for somebody else is not ours', async () => {
  const range = await rangeAfter((chain) => {
    chain.emit(USDC, ABI.erc20, 'Transfer', { from: CALLER, to: STRANGER, value: 5n * M });
    chain.emit(TOKEN, ABI.erc20, 'Transfer', { from: STRANGER, to: CALLER, value: 5n * M });
    chain.wrap(C_TOKEN, STRANGER, 9n * M);
  });
  assert.equal(range.publicUsdcWrapped, '0');
  assert.equal(range.publicTokensWrapped, '0');
});

test('range: public conversions after a withdrawal and before the end are reported, not turned into a claim', async () => {
  const range = await rangeAfter(
    (chain) => chain.wrap(C_TOKEN, CALLER, 4_000_000n * M),
    (chain, id) => {
      chain.unwrap(C_TOKEN, CALLER, 1n * M); // before any withdrawal
      chain.withdraw(id);
      chain.unwrap(C_TOKEN, CALLER, 600_000n * M);
      chain.wait(8 * DAY);
      chain.unwrap(C_TOKEN, CALLER, 2n * M); // after the end
    },
  );
  assert.equal(range.convertedAfterWithdrawal, String(600_000n * M));
});
