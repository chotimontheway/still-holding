import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult } from 'viem';
import { ABI } from '../shared/chain.js';
import { createFinalizer } from './finalizer.js';
import { createIndexer } from './indexer.js';
import { DAY, DESK_TERMS, T0, emptyStore, fakeChain } from './testing.js';

const wrongState = () => new ContractFunctionExecutionError(
  new ContractFunctionRevertedError({ abi: ABI.vault, data: encodeErrorResult({ abi: ABI.vault, errorName: 'WrongState' }), functionName: 'finalize' }),
  { abi: ABI.vault, functionName: 'finalize', args: [1n, true, '0x01'] },
);

function setup(t) {
  const chain = fakeChain(), posted = [], asked = [];
  t.mock.timers.enable({ apis: ['Date'], now: T0 * 1000 });
  t.mock.method(console, 'log', () => {}); // the server writes its log there
  /** One server with its own database and its own view of Zama. */
  const server = () => {
    const store = emptyStore(), indexer = createIndexer({ client: chain.client, store, deskTerms: async () => DESK_TERMS });
    const s = {
      zama: async () => ({ meets: true, proof: '0x01' }),
      finalizer: createFinalizer({
        client: chain.client, store,
        reveal: (handle) => { asked.push(handle); return s.zama(handle); },
        wallet: { async send({ functionName, args: [id, meets, proof] }) {
          if (chain.calls[Number(id) - 1].state !== 1) throw wrongState();
          posted.push([functionName, id, meets, proof]);
          chain.answer(Number(id), meets);
          return '0xhash';
        } },
      }),
      async round() { await indexer.round(); await s.finalizer.round(); },
    };
    return s;
  };
  return { chain, posted, asked, server, wait: (seconds) => { chain.wait(seconds); t.mock.timers.setTime(chain.time() * 1000); } };
}

test('the answer for a new call is posted once', async (t) => {
  const { chain, posted, server, wait } = setup(t), one = server();
  chain.lock();
  for (let i = 0; i < 5; i++) { wait(1); await one.round(); }
  assert.deepEqual(posted, [['finalize', 1n, true, '0x01']]);
});

test('two servers at the same time: one wins, the other one stops', async (t) => {
  const { chain, posted, asked, server, wait } = setup(t), one = server(), two = server();
  chain.lock();
  wait(1);
  await Promise.all([one.round(), two.round()]);
  assert.equal(asked.length, 2, 'both had asked');
  for (let i = 0; i < 30; i++) { wait(1); await Promise.all([one.round(), two.round()]); }
  assert.equal(posted.length, 1);
  assert.equal(asked.length, 2, 'and nobody asks again');
});

test('Zama is slow: every 3 seconds first, then slower, never after 24 hours', async (t) => {
  const { chain, posted, asked, server, wait } = setup(t), one = server();
  one.zama = async () => { throw new Error('not ready'); };
  chain.lock();
  for (let i = 0; i < 60; i++) { wait(1); await one.round(); }
  assert.ok(asked.length >= 18 && asked.length <= 21, `${asked.length} questions in the first minute`);
  asked.length = 0;
  for (let i = 0; i < 360; i++) { wait(10); await one.round(); }
  assert.ok(asked.length >= 8 && asked.length <= 30, `${asked.length} questions in the next hour`);
  one.zama = async () => ({ meets: false, proof: '0x02' });
  wait(600);
  await one.round();
  assert.deepEqual(posted, [['finalize', 1n, false, '0x02']]);

  chain.lock();
  wait(DAY + 1);
  asked.length = 0;
  await one.round();
  assert.equal(asked.length, 0);
});

test('a call that hangs does not hold up the next one', async (t) => {
  const { chain, posted, server, wait } = setup(t), one = server();
  one.zama = () => new Promise(() => {});
  chain.lock();
  wait(1);
  one.round();
  await new Promise(setImmediate);
  one.zama = async () => ({ meets: true, proof: '0x01' });
  chain.lock();
  wait(1);
  await one.round();
  assert.deepEqual(posted.map(([, id]) => id), [2n]);
});
