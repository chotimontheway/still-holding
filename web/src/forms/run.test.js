// A sent transaction that the wallet or the node changes afterwards. The little that a browser has is made here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TransactionNotFoundError, WaitForTransactionReceiptTimeoutError } from 'viem';

const saved = new Map();
Object.assign(globalThis, {
  addEventListener() {}, dispatchEvent() {},
  localStorage: { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: (key) => saved.delete(key) },
});
const { chain, connect } = await import('../wallet.js');
const { keyOf } = await import('../ui/dom.js');
const { openTx, txStep } = await import('./run.js');

const OLD = `0x${'aa'.repeat(32)}`, NEW = `0x${'bb'.repeat(32)}`, MINE = `0x${'11'.repeat(20)}`;
const answers = { eth_requestAccounts: [MINE], eth_chainId: '0x61' };
chain.getBalance = async () => 0n;
await connect({ info: { rdns: 'test', name: 'Test' }, provider: { request: async ({ method }) => answers[method] } });

/** The wait ends with this receipt. `reason`: why another one took its place. */
const ends = (receipt, reason) => { chain.waitForTransactionReceipt = async ({ onReplaced }) => { if (reason) onReplaced({ reason }); return receipt; }; };
const sent = (options) => {
  const step = { place: 'here', kind: 'take', text: '', hash: OLD, ...options };
  saved.set(keyOf(`sh-tx:${step.place}`), JSON.stringify({ kind: 'take', hash: OLD, wallet: MINE })); // as before a reload
  return txStep(step);
};

test('a transaction cancelled in the wallet is not done, and is forgotten', async () => {
  for (const reason of ['cancelled', 'replaced']) {
    ends({ status: 'success', transactionHash: NEW, logs: [] }, reason);
    let isDone = false;
    await assert.rejects(sent({ keep: true, then: () => { isDone = true; } }).work(() => {}), { kind: 'reverted', isOver: true, message: /cancelled or replaced in your wallet/ });
    assert.equal(isDone, false);
    assert.equal(openTx('here'), null);
  }
});

test('one that was sped up goes on under its new hash', async () => {
  ends({ status: 'success', transactionHash: NEW, logs: [] }, 'repriced');
  const told = [];
  await sent({ keep: true }).work((line) => told.push(line));
  assert.equal(openTx('here').hash, NEW);
  assert.equal(told.at(-1).tx, NEW);
  await sent({}).work(() => {});
  assert.equal(openTx('here'), null);
});

test('a visitor who stops forgets a transaction only when the node does not know it', async () => {
  chain.waitForTransactionReceipt = async () => { throw new WaitForTransactionReceiptTimeoutError({ hash: OLD }); };
  const stop = async (options) => { await sent(options).work(() => {}).catch((error) => error.onStop?.()); return openTx(options.place ?? 'here'); };

  chain.getTransaction = async () => ({ hash: OLD });
  assert.equal((await stop({})).hash, OLD, 'it is still waiting');
  chain.getTransaction = async () => { throw new Error('the node is down'); };
  assert.equal((await stop({})).hash, OLD, 'nobody knows');
  chain.getTransaction = async () => { throw new TransactionNotFoundError({ hash: OLD }); };
  assert.equal(await stop({}), null);
  assert.equal((await stop({ place: 'make:lock' })).hash, OLD, 'a lock is looked up on the chain');
});
