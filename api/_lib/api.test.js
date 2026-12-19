// The call page and the share picture, run against a small chain and a small server of our own.
// Vercel makes a function of every file directly in api/, so this one lives in _lib.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, beforeEach, test } from 'node:test';
import { decodeFunctionData, encodeFunctionResult, getAddress, multicall3Abi, parseAbi, zeroAddress, zeroHash } from 'viem';
import { ABI, ADDR } from '../../shared/chain.js';

const HOUR = 3_600, DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);
const CALLER = getAddress(`0x${'12'.repeat(20)}`), CREATOR = getAddress(`0x${'34'.repeat(20)}`);
const HOLDING = 4, EXIT = 5, BROKEN = 6, KEPT = 7; // the numbers of statusOf
const CLOCK = parseAbi(['function getBlockNumber() view returns (uint256)', 'function getCurrentBlockTimestamp() view returns (uint256)']);

const chain = {}, ours = {};
beforeEach(() => {
  Object.assign(chain, {
    down: false, status: HOLDING, symbol: 'PLUM', code: '0x', time: now(),
    call: {
      caller: CALLER, lockedAt: now() - DAY, deadline: now() + 6 * DAY, token: ADDR.cToken, exitAt: 0, notice: 6 * HOUR,
      state: 2, level: 2, viewer: zeroAddress, answeredAt: now() - DAY + 5, minUnits: 1_000_000n * 10n ** 6n,
      locked: zeroHash, allowance: zeroHash, meets: zeroHash,
    },
  });
  Object.assign(ours, { down: false, answer: serverAnswer() });
});

const serverAnswer = () => ({
  vault: ADDR.vault, asOf: now() - 20,
  call: {
    id: 1, status: 'Holding', caller: CALLER.toLowerCase(), level: 2, minUnits: '1000000000000', notice: 6 * HOUR,
    lockedAt: now() - DAY, deadline: now() + 6 * DAY, exitAt: null, answeredAt: now() - DAY + 5, viewer: null, byCreator: false,
    token: { address: ADDR.token, confidential: ADDR.cToken, name: 'Plum', symbol: 'PLUM', creator: CREATOR, supplyUnits: '1000000000000000' },
    x: { handle: 'nam_calls', postUrl: 'https://x.com/nam_calls/status/1', postedAt: now() - DAY + 60, confirmedAt: now() - DAY + 90, late: false, deleted: false },
    firstPost: null,
  },
  timeline: [{ kind: 'withdrawal', at: now() - HOUR, tx: `0x${'ab'.repeat(32)}` }],
  range: {
    min: '1000000000000', orders: [{ maxTokens: '5000000000000' }], usdcFromElsewhere: true, publicUsdcWrapped: '0', lowestBuyPriceE12: null,
    tokensFromElsewhere: false, publicTokensWrapped: '0', convertedAfterWithdrawal: '0',
  },
  valueUsd: '3810000', tokenCreatedAt: now() - DAY - 3 * HOUR,
});

/** Answers one contract read in the way the real contracts do. */
function read(data) {
  const abi = [...ABI.vault, ...ABI.factory, ...ABI.erc20, ...CLOCK, ...multicall3Abi];
  const { functionName, args } = decodeFunctionData({ abi, data });
  const result = {
    aggregate3: () => args[0].map(({ callData }) => ({ success: true, returnData: read(callData) })),
    getBlockNumber: () => 149_232_633n,
    getCurrentBlockTimestamp: () => BigInt(chain.time),
    getCall: () => chain.call,
    statusOf: () => (args[0] === 1n ? chain.status : 0),
    infoOf: () => ({ underlying: ADDR.token, creator: CREATOR, supplyUnits: 10n ** 15n }),
    name: () => 'Plum',
    symbol: () => chain.symbol,
  }[functionName]();
  return encodeFunctionResult({ abi, functionName, result });
}

async function listen(answer) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const reply = answer(req, body && JSON.parse(body));
    if (reply) res.end(JSON.stringify(reply)); else res.destroy();
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  after(() => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${server.address().port}`;
}

process.env.BSC_TESTNET_RPC = await listen((_, { id, method, params }) =>
  !chain.down && { jsonrpc: '2.0', id, result: method === 'eth_getCode' ? chain.code : read(params[0].data) });
process.env.API_URL = await listen(() => !ours.down && ours.answer);
const { readCall } = await import('./read.js');
const { default: callPage } = await import('../call.js');
const { default: sharePicture } = await import('../share.js');

const TEMPLATE = `<head>${part('head')}</head><main data-status="checking">${part('stage')}${part('details')}</main>${part('data')}`;
function part(name) { return `<!--call:${name}-->before<!--/call:${name}-->`; }

/** Opens a page or a picture and returns what the visitor gets. */
async function open(handler, query) {
  const headers = {}, res = { setHeader: (name, value) => { headers[name] = value; }, end: (body) => { res.body = body; } };
  await handler({ query, headers: { host: 'holding.test', 'x-forwarded-proto': 'https' }, template: () => TEMPLATE }, res);
  return { code: res.statusCode, headers, body: res.body };
}
const field = (body) => /<main data-status="(\w+)"/.exec(body)[1];

test('the chain decides, our server adds the X account and the story', async () => {
  ours.answer.call.status = 'Broken';
  ours.answer.call.deadline = 1;
  const page = await readCall('1');
  assert.equal(page.state, 'ok');
  assert.equal(page.call.status, 'Holding');
  assert.equal(page.call.deadline, chain.call.deadline);
  assert.equal(page.call.x.handle, 'nam_calls');
  assert.equal(page.timeline[0].kind, 'withdrawal');
});

test('an answer of our server about another call with this number is thrown away', async (t) => {
  for (const change of [{ caller: CREATOR }, { lockedAt: now() - 2 * DAY }]) {
    ours.answer = serverAnswer();
    Object.assign(ours.answer.call, change);
    const page = await readCall('1');
    assert.deepEqual([page.call.x, page.timeline, page.range], [null, null, null]);
  }
  t.mock.method(console, 'error', () => {});
  chain.down = true;
  assert.equal((await readCall('1')).call.status, 'Holding');
  ours.answer.vault = CREATOR;
  assert.equal((await readCall('1')).call, null, 'not even as the last known status');
});

test('a number that is no call, and a key that is no number', async () => {
  for (const key of ['2', '0', '01', '-1', '1e3', 'abc', '9'.repeat(30)]) assert.equal((await readCall(key)).state, 'missing', key);
});

test('a wallet that is a contract is marked, one with EIP-7702 code is not', async () => {
  assert.equal((await readCall('1')).contractWallet, false);
  chain.code = '0x60806040';
  assert.equal((await readCall('1')).contractWallet, true);
  chain.code = `0xef0100${'56'.repeat(20)}`;
  assert.equal((await readCall('1')).contractWallet, false);
});

test('the page is complete in the HTML', async () => {
  const { code, headers, body } = await open(callPage, { id: '1' });
  assert.equal(code, 200);
  assert.match(headers['Cache-Control'], /max-age=0.*s-maxage=5/);
  assert.equal(field(body), 'holding');
  for (const text of ['Still<br>holding', '0.1% of supply', '@nam_calls', 'about 3.81 USDC', 'Asked to take some out', CALLER]) {
    assert.ok(body.includes(text), text);
  }
  assert.match(body, /og:image" content="https:\/\/holding\.test\/share\/1\/holding-\d{8}T\d\d\.png"/);
  assert.ok(!body.includes('before<'), 'every part is replaced');
});

test('each status has its own colour and words', async () => {
  const ended = { lockedAt: now() - 7 * DAY, deadline: now() - HOUR };
  for (const [status, change, color, words] of [
    [EXIT, { exitAt: now() + HOUR }, 'exiting', 'Exit<br>announced'],
    [BROKEN, { exitAt: now() - HOUR }, 'broken', 'Call<br>broken'],
    [KEPT, ended, 'kept', 'Kept<br>to the end'],
    [1, { state: 1, answeredAt: 0 }, 'checking', 'Checking<br>the promise'],
    [2, { state: 3 }, 'checking', 'Did not<br>open'],
    [3, { state: 4, answeredAt: 0, lockedAt: now() - 2 * DAY }, 'checking', 'took the tokens back'],
  ]) {
    const call = { ...chain.call };
    Object.assign(chain, { status, call: { ...call, ...change } });
    const { body } = await open(callPage, { id: '1' });
    assert.equal(field(body), color, words);
    assert.ok(body.includes(words), words);
    assert.ok(!body.includes('Still holding:'), 'the title does not say Still holding');
    chain.call = call;
  }
});

test('without our server the status stands, and the page says what is missing', async () => {
  ours.down = true;
  const { code, body } = await open(callPage, { id: '1' });
  assert.equal(code, 200);
  assert.equal(field(body), 'holding');
  assert.match(body, /Our server is not answering/);
  assert.ok(!body.includes('X account not confirmed'), 'we do not know that');
});

test('data of our server that cannot be shown does not hide the status', async (t) => {
  t.mock.method(console, 'error', () => {});
  ours.answer.valueUsd = 3.81;
  const { code, body } = await open(callPage, { id: '1' });
  assert.equal(code, 200);
  assert.equal(field(body), 'holding');
  assert.match(body, /Our server is not answering/);
});

test('without the chain, or with a node far behind, nothing looks held', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const change of [{ down: true }, { down: false, time: now() - 700 }]) {
    Object.assign(chain, change);
    const { code, headers, body } = await open(callPage, { id: '1' });
    assert.equal(code, 503);
    assert.equal(headers['Cache-Control'], 'no-store');
    assert.equal(field(body), 'checking');
    assert.match(body, /We cannot<br>check<br>right now/);
    assert.match(body, /Last known: Still holding, /);
  }
});

test('a wrong link', async () => {
  const { code, body } = await open(callPage, { id: '2' });
  assert.equal(code, 404);
  assert.match(body, /We cannot<br>find<br>this call/);
  assert.ok(!body.includes('og:image'));
});

test('a token name cannot put markup or a script into the page', async () => {
  // Tokens are read once, so this needs an address that was not read before.
  chain.symbol = '</script><img src=x onerror=alert(1)>';
  chain.call.token = getAddress(`0x${'78'.repeat(20)}`);
  const { body } = await open(callPage, { id: '1' });
  assert.ok(!body.includes('<img'));
  assert.equal(body.split('</script>').length, 2);
  const data = JSON.parse(/id="page">(.*)<\/script>/.exec(body)[1]);
  assert.equal(data.call.token.symbol, chain.symbol);
});

test('the share picture is a PNG of the status of now', async (t) => {
  t.mock.method(console, 'error', () => {});
  const name = `holding-${new Date().toISOString().slice(0, 13).replaceAll('-', '')}`;
  const good = await open(sharePicture, { id: '1', name });
  assert.equal(good.code, 200);
  assert.equal(good.headers['Content-Type'], 'image/png');
  assert.match(good.headers['Cache-Control'], /max-age=3600/);
  assert.deepEqual([...good.body.subarray(1, 4)], [...Buffer.from('PNG')]);
  assert.deepEqual([good.body.readUInt32BE(16), good.body.readUInt32BE(20)], [1200, 630]);

  assert.match((await open(sharePicture, { id: '1', name: name.replace('holding', 'kept') })).headers['Cache-Control'], /max-age=60,/);
  assert.match((await open(sharePicture, { id: '1', name: 'now' })).headers['Cache-Control'], /max-age=60,/);
  for (const old of ['holding-20260101T00', 'anything', '']) {
    const { code, headers, body } = await open(sharePicture, { id: '1', name: old });
    assert.deepEqual([code, headers.Location, body], [302, '/share/1/now.png', undefined], 'no drawing for a made up name');
  }
  assert.equal((await open(sharePicture, { id: '2', name })).code, 404);
  chain.down = true;
  assert.equal((await open(sharePicture, { id: '1', name })).headers['Cache-Control'], 'no-store');
});
