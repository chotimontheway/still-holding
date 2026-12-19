import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { ADDR } from '../shared/chain.js';
import { createAnswers } from './answers.js';
import { createApi, createLimiter, networkOf } from './http.js';
import { createIndexer } from './indexer.js';
import { Refused } from './xpost.js';
import { CALLER, DAY, DESK_TERMS, HOUR, STRANGER, VAULT, emptyStore, fakeChain } from './testing.js';

const SITE = 'https://site.test';
const chain = fakeChain(), store = emptyStore(), answers = createAnswers(store);
const indexer = createIndexer({ client: chain.client, store, deskTerms: async () => DESK_TERMS });
const desk = { state: async () => ({ paused: null, lastPokeAt: 123, spotE12: '4000000', buyPriceE12: '4040000' }) };
const health = { state: () => ({ ok: true, problems: [] }) };
const got = [];
const posts = {
  async claim(id, body) { got.push(['claim', id, body]); if (body.postUrl === 'bad') throw new Refused(422, 'A plain reason.'); if (body.postUrl === 'crash') throw new Error('secret detail'); },
  async firstPost(id, body) { got.push(['first', id, body]); },
};
const push = { publicKey: 'the-key', follow: (body) => { got.push(['follow', body]); }, unfollow: (body) => { got.push(['unfollow', body]); } };
const servers = [];

function serve(options = {}) {
  const server = createApi({
    store, client: chain.client, past: (read) => read(chain.client), answers, desk, posts, push, health, origins: [SITE, 'http://localhost:5190'], trustProxy: false, ...options,
  });
  servers.push(server);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve(async (path, options) => {
      const answer = await fetch(base + path, options);
      const text = await answer.text();
      return { status: answer.status, headers: answer.headers, body: text && JSON.parse(text) };
    });
  }));
}
const json = (body, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

let ask;
before(async () => {
  for (let i = 0; i < 23; i++) { chain.open(); chain.wait(1); } // 1 to 23 hold
  for (const [id, notice] of [[5, 6 * HOUR], [6, HOUR], [7, HOUR]]) { chain.calls[id - 1].notice = notice; }
  const short = chain.open({ duration: DAY }); // 24 will be kept
  chain.lock(); // 25 is never answered
  chain.answer(chain.lock(), false); // 26 did not open
  chain.exit(7); // broken by the time we look
  chain.wait(DAY);
  chain.exit(5);
  chain.exit(6);
  chain.wait(60);
  await indexer.round();
  ask = await serve();
  assert.equal(short, 24);
});
after(() => servers.forEach((server) => server.close()));

test('lists: exits soonest first, then holding newest first, then ended newest first, in pages without gaps', async () => {
  const ids = [];
  let cursor = '', pages = 0;
  do {
    const { status, body } = await ask(`/v1/calls?filter=all&cursor=${cursor}`);
    assert.equal(status, 200);
    assert.ok(body.calls.length <= 20);
    assert.deepEqual(body.counts, { exits: 2, holding: 20, ended: 2 });
    ids.push(...body.calls.map(({ id }) => id));
    cursor = body.next ?? '';
    pages++;
  } while (cursor);
  assert.equal(pages, 2);
  assert.deepEqual(ids, [6, 5, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 4, 3, 2, 1, 24, 7], 'checking and not opened calls are missing');
  assert.deepEqual((await ask('/v1/calls?filter=ended')).body.calls.map(({ status }) => status), ['Kept', 'Broken']);
  assert.deepEqual((await ask('/v1/calls?filter=exits')).body.calls.map(({ id }) => id), [6, 5]);
});

test('a page stays right when calls change their place between two requests', async () => {
  const { body } = await ask('/v1/calls');
  chain.exit(2);
  chain.wait(1);
  await indexer.round();
  const rest = await ask(`/v1/calls?cursor=${body.next}`);
  assert.deepEqual(rest.body.calls.map(({ id }) => id), [1, 24, 7]);
});

test('one call, with everything the page needs', async () => {
  const { body } = await ask('/v1/calls/24');
  assert.deepEqual(Object.keys(body), ['vault', 'asOf', 'call', 'timeline', 'range', 'code', 'valueUsd', 'tokenCreatedAt']);
  assert.deepEqual(Object.keys(body.call), ['id', 'status', 'caller', 'token', 'level', 'minUnits', 'lockedAt', 'deadline', 'exitAt', 'notice', 'answeredAt', 'viewer', 'valueUsd', 'byCreator', 'x', 'firstPost']);
  assert.deepEqual([body.call.status, body.call.viewer, body.call.x, body.call.firstPost, body.call.byCreator], ['Kept', null, null, null, false]);
  assert.match(body.code, /^SH-24-/);
  assert.equal(body.call.token.name, 'Plum <b>', 'raw, the page escapes it');
  assert.equal(body.vault, VAULT, 'number 24 of another vault is another call');
});

test('profiles and tokens', async () => {
  assert.equal((await ask(`/v1/callers/${CALLER.toLowerCase()}`)).body.counts.notOpened, 1);
  assert.deepEqual((await ask(`/v1/callers/${STRANGER}`)).body.calls, []);
  assert.deepEqual((await ask('/v1/callers/%40Nobody')).body, { ...(await ask('/v1/callers/Nobody')).body });
  for (const q of ['', 'plu', '$PLUM', ADDR.token, ADDR.cToken.toLowerCase()]) {
    const { tokens } = (await ask(`/v1/tokens?q=${encodeURIComponent(q)}`)).body;
    assert.equal(tokens.length, 1, q);
    assert.equal(tokens[0].priceE12, '4000000');
  }
  assert.deepEqual((await ask("/v1/tokens?q=%25' OR 1=1")).body.tokens, []);
  assert.deepEqual((await ask(`/v1/desk/${ADDR.cToken}`)).body, { vault: VAULT, paused: null, lastPokeAt: 123, buyPriceE12: '4040000' });
});

test('the range for a lock that has not started', async () => {
  const { status, body } = await ask(`/v1/range/${ADDR.cToken}/${CALLER}`);
  assert.equal(status, 200);
  assert.equal(body.range.min, null);
  assert.ok(Array.isArray(body.range.orders));
  assert.equal((await ask(`/v1/range/${ADDR.cToken}/nobody`)).status, 400);
  assert.equal((await ask(`/v1/range/${STRANGER}/${CALLER}`)).status, 404);
});

test('bad addresses and bad input are refused in plain words', async () => {
  const cases = [
    [404, '/v1/calls/99'], [404, '/v1/calls/0'], [404, '/v1/calls/abc'], [404, '/v1/calls/1.5'], [404, '/'], [404, '/v1/calls/1/claim/x'],
    [400, '/v1/calls?filter=x'], [400, '/v1/calls?filter=constructor'], [400, '/v1/calls?cursor=1'], [400, "/v1/calls?cursor=0.1.1'--"], [400, '/v1/calls?cursor=9.1.1'],
    [400, '/v1/callers/0x123-'], [400, '/v1/callers/a%20b'], [400, '/v1/callers/%E0%A4%A'], [400, '/v1/callers/name_is_far_too_long'],
    [404, `/v1/desk/${STRANGER}`], [405, '/v1/push/subscribe'], [405, '/v1/health', { method: 'DELETE' }],
    [400, '/v1/calls/1/claim', json('{')], [400, '/v1/calls/1/claim', json('[]')], [400, '/v1/calls/1/claim', json('null')], [400, '/v1/push/subscribe', json('"x"')],
    [413, '/v1/calls/1/claim', json({ postUrl: 'x'.repeat(4100) })],
  ];
  for (const [status, path, options] of cases) {
    const answer = await ask(path, options);
    assert.equal(answer.status, status, path);
    assert.match(answer.body.error, /^[A-Z][^<>{}]+\.$/, path);
  }
  assert.equal(got.length, 0, 'nothing of this reached the services');
});

test('changes reach their service, and errors do not leak', async (t) => {
  t.mock.method(console, 'log', () => {});
  const proof = { postUrl: 'https://x.com/a/status/1', signature: '0x12' };
  assert.equal((await ask('/v1/calls/1/claim', json(proof))).body.call.id, 1);
  assert.equal((await ask('/v1/calls/1/first-post', json(proof))).body.call.id, 1);
  const subscribed = await ask('/v1/push/subscribe', json({ callId: 1 }));
  assert.deepEqual([subscribed.status, subscribed.body], [204, '']);
  assert.equal((await ask('/v1/push/subscribe', json({ callId: 1 }, 'DELETE'))).status, 204);
  assert.deepEqual(got.map(([name]) => name), ['claim', 'first', 'follow', 'unfollow']);
  assert.deepEqual((await ask('/v1/calls/1/claim', json({ postUrl: 'bad' }))).body, { error: 'A plain reason.' });
  const crash = await ask('/v1/calls/1/claim', json({ postUrl: 'crash' }));
  assert.equal(crash.status, 502);
  assert.doesNotMatch(crash.body.error, /secret/);
  assert.equal((await ask('/v1/push/key')).body.key, 'the-key');
});

test('only our own pages may read the answers in a browser', async () => {
  const from = async (origin, options) => (await ask('/v1/health', { ...options, headers: { origin } })).headers.get('access-control-allow-origin');
  assert.equal(await from(SITE), SITE);
  assert.equal(await from('http://localhost:5190'), 'http://localhost:5190');
  assert.equal(await from('https://evil.test'), null);
  const preflight = await ask('/v1/push/subscribe', { method: 'OPTIONS', headers: { origin: SITE, 'access-control-request-method': 'DELETE' } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-methods'), /DELETE/);
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'content-type');
});

test('too many requests are stopped for one visitor only', async () => {
  let now = 0;
  const limited = await serve({ trustProxy: true, limit: createLimiter({ GET: 2, POST: 1, CHAIN: 1 }, () => now), siteKey: 'ours' });
  const from = async (forwarded, options) => (await limited('/v1/health', { ...options, headers: { 'x-forwarded-for': forwarded } })).status;
  assert.deepEqual([await from('1.1.1.1'), await from('1.1.1.1'), await from('1.1.1.1')], [200, 200, 429]);
  assert.equal(await from('2.2.2.2'), 200);
  assert.equal(await from('9.9.9.9, 1.1.1.1'), 429, 'an invented first entry does not help');
  assert.equal(await from('1.1.1.1', { method: 'POST' }), 405, 'writing has its own limit');
  assert.equal(await from('1.1.1.1', { method: 'DELETE' }), 429);
  const ours = await limited('/v1/health', { headers: { 'x-forwarded-for': '1.1.1.1', 'x-site-key': 'ours' } });
  assert.equal(ours.status, 200, 'our own pages are not one visitor');
  now = 60_000;
  assert.equal(await from('1.1.1.1'), 200);

  const direct = await serve({ limit: createLimiter({ GET: 1, POST: 1 }, () => 0) });
  assert.equal((await direct('/v1/health', { headers: { 'x-forwarded-for': '1.1.1.1' } })).status, 200);
  assert.equal((await direct('/v1/health', { headers: { 'x-forwarded-for': '2.2.2.2' } })).status, 429, 'without our proxy the header means nothing');
});

test('a read of its own from the node has a lower limit, and the same wallet is only looked up once', async () => {
  const api = await serve({ limit: createLimiter({ GET: 9, POST: 1, CHAIN: 1 }, () => 0) });
  const range = async (wallet) => (await api(`/v1/range/${ADDR.cToken}/${wallet}`)).status;
  assert.deepEqual([await range(CALLER), await range(CALLER.toLowerCase()), await range(STRANGER)], [200, 200, 429]);
});

test('a whole IPv6 network is one visitor', () => {
  assert.equal(networkOf('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2');
  assert.equal(networkOf('2001:db8:1:2::9'), networkOf('2001:0db8:0001:0002:ffff::'));
  assert.notEqual(networkOf('2001:db8:1:3::9'), networkOf('2001:db8:1:2::9'));
  assert.equal(networkOf('::1'), '0:0:0:0');
  assert.equal(networkOf('203.0.113.9'), '203.0.113.9');
  assert.equal(networkOf('::ffff:203.0.113.9'), '::ffff:203.0.113.9');
});

test('before the first read of the chain nothing is claimed', async () => {
  const empty = emptyStore();
  const early = await serve({ store: empty, answers: createAnswers(empty) });
  for (const path of ['/v1/health', '/v1/calls', '/v1/calls/1']) assert.equal((await early(path)).status, 503);
});
