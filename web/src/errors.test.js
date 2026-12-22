import { createServer } from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWalletClient, custom, zeroAddress } from 'viem';
import { bscTestnet } from 'viem/chains';
import { ABI, ADDR, publicClient } from '../../shared/chain.js';
import { explain } from './errors.js';

/** What a page says when the wallet answers a transaction with this error. */
async function refusedWith(error) {
  const provider = { request: async ({ method }) => { if (method === 'eth_chainId') return '0x61'; throw error; } };
  const client = createWalletClient({ account: zeroAddress, chain: bscTestnet, transport: custom(provider, { retryCount: 0 }) });
  const call = { address: ADDR.vault, abi: ABI.vault, functionName: 'announceExit', args: [1n], gas: 1n, gasPrice: 1n };
  return explain(await client.writeContract(call).catch((e) => e));
}
const metaMask = (message) => ({ code: -32603, message: 'Internal JSON-RPC error.', data: { code: -32000, message } });

test('the reason of the node is shown, also when the wallet hides it under a general one', async () => {
  assert.deepEqual(await refusedWith(metaMask('txpool is full')), { title: 'BNB testnet is too busy right now.', text: 'Nothing was sent. Try again in a minute.', kind: 'chain' });
  assert.equal((await refusedWith(metaMask('insufficient funds for gas * price + value'))).kind, 'gas');
  assert.match((await refusedWith(metaMask('replacement transaction underpriced'))).text, /said: replacement transaction underpriced$/);
  const busy = 'RPC endpoint returned too many errors, retrying in 0.5 minutes.';
  assert.equal((await refusedWith({ code: -32603, message: busy })).text, `Your wallet or the network said: ${busy}`);
  assert.equal((await refusedWith({ code: 4001, message: 'User rejected the request.' })).kind, 'rejected');
});

test('a node that refuses to answer is a problem of the chain, in our words', async (t) => {
  const node = createServer((req, res) => { res.statusCode = 429; res.end(); }).listen(0, '127.0.0.1');
  t.after(() => node.close());
  await new Promise((done) => node.once('listening', done));
  const error = await publicClient(`http://127.0.0.1:${node.address().port}`).getBalance({ address: zeroAddress }).catch((e) => e);
  assert.deepEqual(explain(error), { title: 'BNB testnet is not answering.', text: 'Nothing was sent. Check your connection and try again.', kind: 'chain' });
});

test('an answer of our own server is shown as it is', () => {
  const error = Object.assign(new Error('Our server could not answer.'), { name: 'ApiError', status: 500 });
  assert.deepEqual(explain(error), { title: '', text: 'Our server could not answer.', kind: '' });
});
