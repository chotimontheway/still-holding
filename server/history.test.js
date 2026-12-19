import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnswers } from './answers.js';
import { createHealth } from './health.js';
import { HISTORY_CHUNK, historyClients, isForgotten, pastReader } from './history.js';
import { createIndexer } from './indexer.js';
import { CALLER, DESK_TERMS, M, START, emptyStore, fakeChain } from './testing.js';

const KEPT = 10_000; // blocks that the first node still has
const pruned = () => Object.assign(new Error('RPC Request failed.'), { details: 'pruned history unavailable: requested 1' });

/** The same chain behind two nodes: one forgets, the other takes only small ranges. The first behaves as the real one did. */
function twoNodes(t) {
  const lines = [], chain = fakeChain(), store = emptyStore(), full = { ...chain.client }, used = { history: 0, down: false };
  t.mock.method(console, 'log', (...parts) => lines.push(parts.slice(1).join(' ')));
  const recent = (block) => { if (block !== undefined && Number(block) < chain.block - KEPT) throw pruned(); };
  const client = {
    ...full,
    readContract: async (query) => { recent(query.blockNumber); return full.readContract(query); },
    getBlock: async (query = {}) => { recent(query.blockNumber); return full.getBlock(query); },
    getLogs: async (query) => {
      if (!query.address) recent(query.fromBlock);
      const found = await full.getLogs(query);
      return found.filter((entry) => Number(entry.blockNumber) >= chain.block - KEPT); // and says nothing about the rest
    },
  };
  const ask = () => { used.history++; if (used.down) throw new Error('busy'); };
  const history = {
    ...full,
    readContract: async (query) => { ask(); return full.readContract(query); },
    getLogs: async (query) => {
      ask();
      assert.ok(query.toBlock - query.fromBlock < HISTORY_CHUNK, 'never more than it allows');
      return full.getLogs(query);
    },
  };
  const indexer = createIndexer({ client, history, store, deskTerms: async () => DESK_TERMS });
  const read = async (seconds = 1) => { chain.wait(seconds); await indexer.round(); await indexer.readPast(); };
  return { chain, store, used, lines, read, answers: createAnswers(store) };
}

test('only an answer about a forgotten block goes to the second node', async () => {
  for (const text of ['pruned history unavailable: requested 5', 'missing trie node abc', 'Unknown state. First available state is 1', 'historical state abc is not available']) {
    assert.ok(isForgotten(new Error(text)), text);
  }
  const past = pastReader('ours', 'second');
  assert.equal(await past(async (node) => { if (node === 'ours') throw pruned(); return node; }), 'second');
  await assert.rejects(past(async () => { throw new Error('the node is down'); }), /down/);
  await assert.rejects(pastReader('ours')(async () => { throw pruned(); }), /RPC/, 'without a second node');
});

test('a server that was away for long reads the gap from the second node, in small pieces', async (t) => {
  const { chain, used, read, answers } = twoNodes(t);
  const id = chain.open();
  chain.withdraw(id);
  chain.wait(13_000);
  await read();
  assert.equal(answers.one(id).call.status, 'Holding', 'the state does not wait for the history');
  await read();
  assert.deepEqual(answers.one(id).timeline.map(({ kind }) => kind), ['locked', 'opened', 'withdrawal']);
  assert.equal(answers.one(id).valueUsd, String(4n * M));
  const before = used.history;
  await read();
  assert.equal(used.history, before, 'our own node is enough again');
});

test('one fact that nobody can read holds back nothing else, and the health check names it', async (t) => {
  const { chain, store, used, lines, read, answers } = twoNodes(t);
  t.mock.timers.enable({ apis: ['Date'], now: chain.time() * 1000 });
  chain.wait(20_000); // our first block, where the old USDC is read, is forgotten
  store.setMeta('events', chain.block);
  used.down = true;
  const id = chain.open();
  await read();
  assert.equal(answers.one(id).valueUsd, String(4n * M), 'the price is still there');
  await read();
  assert.equal(lines.filter((line) => line.startsWith(`the old USDC of ${CALLER}`)).length, 1, 'not asked again at once');

  await read(1_000);
  t.mock.timers.setTime(chain.time() * 1000);
  const health = createHealth({
    store, client: {}, wallets: [], isRelayerUp: () => true, desk: { state: async () => ({ buyOrdersLeft: null, sellOrdersLeft: null, lastPokeAt: chain.time() }) },
  });
  await health.round();
  assert.match(health.state().problems.join(), /Call 1 misses a fact/);

  used.down = false;
  await read(200);
  await health.round();
  assert.deepEqual(health.state().problems, []);
  used.down = true;
  const second = chain.open();
  await read();
  assert.equal(store.one('SELECT had_usdc FROM calls WHERE id = ?', second).had_usdc, 0, 'the wallet is known from its first call');
});

test('events that the first node once left out are found later with the second one', async (t) => {
  const { chain, store, used, lines, read, answers } = twoNodes(t);
  const old = chain.open();
  await read();
  chain.silent = true;
  chain.wait(500);
  const id = chain.open();
  await read(500);
  assert.deepEqual(answers.one(id).timeline.map(({ tx }) => tx), [null, null]);
  chain.silent = false;
  await read(30_000);
  assert.ok(lines.some((line) => line.startsWith(`events are missing for call ${id}`)));
  for (let i = 0; i < 3; i++) await read();
  assert.ok(answers.one(id).timeline.slice(0, 2).every(({ tx }) => tx));
  assert.ok(used.history > 0);
  assert.equal(store.one("SELECT count(*) AS n FROM events WHERE call_id = ?", old).n, 2, 'nothing twice');
});

test('a token from an old block can still be described', async (t) => {
  const { chain, read, answers } = twoNodes(t);
  chain.wait(20_000);
  const id = chain.open();
  await read();
  assert.equal(answers.one(id).tokenCreatedAt, chain.time(START));
});

test('visitors cannot fill the line of our own questions', async (t) => {
  const answer = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }), { headers: { 'content-type': 'application/json' } });
  t.mock.method(globalThis, 'fetch', answer);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const { ours, visitors } = historyClients('http://127.0.0.1:1');
  const ask = (client) => { const asked = { done: null }; client.transport.request({ method: 'eth_chainId' }, { retryCount: 0 }).then(() => { asked.done = true; }, () => { asked.done = false; }); return asked; };
  const many = Array.from({ length: 10 }, () => ask(visitors)), own = ask(ours);
  for (let i = 0; i < 40; i++) { t.mock.timers.tick(500); await new Promise((done) => setImmediate(done)); }
  assert.deepEqual([many.filter(({ done }) => done).length, many.filter(({ done }) => done === false).length], [4, 6]);
  assert.equal(own.done, true);
});
