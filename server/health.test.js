import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHealth } from './health.js';
import { createIndexer } from './indexer.js';
import { DESK_TERMS, STRANGER, T0, emptyStore, fakeChain } from './testing.js';

test('health names what needs a person, and is well again after it', async (t) => {
  const lines = [], chain = fakeChain(), store = emptyStore();
  t.mock.timers.enable({ apis: ['Date'], now: T0 * 1000 });
  t.mock.method(console, 'log', (...parts) => lines.push(parts.slice(1).join(' ')));
  const indexer = createIndexer({ client: chain.client, store, deskTerms: async () => DESK_TERMS });
  const desk = { buyOrdersLeft: 60, sellOrdersLeft: null, lastPokeAt: T0, paused: 'moving' }, up = { relayer: true, balance: 10n ** 17n };
  const health = createHealth({
    store, client: { getBalance: async () => up.balance }, desk: { state: async () => desk }, isRelayerUp: () => up.relayer, wallets: [STRANGER],
  });
  const wait = async (seconds) => { chain.wait(seconds); t.mock.timers.setTime(chain.time() * 1000); await indexer.round(); };

  const id = chain.lock();
  await wait(10);
  assert.equal(health.state().ok, false, 'not before the first look');
  await health.round();
  assert.deepEqual(health.state(), { ok: true, block: chain.block, blockTime: chain.time(), lagSeconds: 0, relayerOk: true, lastPokeAt: T0, problems: [] });

  await wait(700);
  Object.assign(desk, { buyOrdersLeft: 3, paused: 'warming' });
  Object.assign(up, { relayer: false, balance: 1n });
  await health.round();
  await wait(60);
  await health.round();
  const { ok, problems } = health.state();
  assert.equal(ok, false);
  assert.equal(problems.length, 6);
  for (const words of [/last price sample/, /desk is paused \(warming\)/, /3 buy orders left/, new RegExp(`${STRANGER} holds only`), /Call 1 has waited for its answer for 12 minutes/, /relayer/]) assert.match(problems.join(' '), words);

  desk.paused = 'stale';
  await health.round();
  assert.match(health.state().problems.join(' '), /desk is paused \(stale\)/);

  chain.answer(id);
  await wait(10);
  Object.assign(desk, { buyOrdersLeft: 60, lastPokeAt: chain.time(), paused: null });
  Object.assign(up, { relayer: true, balance: 10n ** 17n });
  await health.round();
  assert.equal(health.state().ok, true);
  assert.deepEqual(lines.map((line) => line.split(':')[0]), ['all is well', 'ALARM', 'all is well'], 'one line for each change');

  t.mock.timers.setTime((chain.time() + 121) * 1000);
  assert.equal(health.state().ok, false, 'old data');
});
