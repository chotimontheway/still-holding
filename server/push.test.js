import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAnswers } from './answers.js';
import { createIndexer } from './indexer.js';
import { createPush, loadVapidKeys } from './push.js';
import { DAY, DESK_TERMS, HOUR, T0, emptyStore, fakeChain } from './testing.js';

const keys = { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') };
const browser = (name) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys });
const VAPID = { publicKey: 'public', privateKey: 'private' };

function setup(t) {
  const chain = fakeChain(), store = emptyStore(), sent = [];
  t.mock.timers.enable({ apis: ['Date'], now: T0 * 1000 });
  t.mock.method(console, 'log', () => {}); // the server writes its log there
  const indexer = createIndexer({ client: chain.client, store, deskTerms: async () => DESK_TERMS });
  const s = {
    chain, store, sent, failWith: null,
    start: () => createPush({
      store, answers: createAnswers(store), siteUrl: 'https://site.test', vapid: VAPID,
      async send(subscription, payload, options) {
        sent.push({ to: subscription.endpoint.split('/').at(-1), ...JSON.parse(payload), options });
        if (s.failWith) throw Object.assign(new Error('refused'), { statusCode: s.failWith });
      },
    }),
    async wait(seconds) { chain.wait(seconds); t.mock.timers.setTime(chain.time() * 1000); await indexer.round(); await s.push.round(); },
  };
  s.push = s.start();
  return s;
}
const titles = (s) => s.sent.map(({ to, title }) => `${to}: ${title.split(':')[0]}`);

test('each change is told once to each browser, also after a restart', async (t) => {
  const s = setup(t), id = s.chain.open();
  await s.wait(5);
  for (const name of ['ann', 'ann', 'bob']) s.push.follow({ subscription: browser(name), callId: id });
  await s.wait(5);
  assert.deepEqual(titles(s), [], 'Holding is no news');
  s.chain.exit(id);
  await s.wait(5);
  s.push = s.start();
  await s.wait(5);
  assert.deepEqual(titles(s), ['ann: Exit announced', 'bob: Exit announced']);
  await s.wait(HOUR);
  await s.wait(5);
  assert.deepEqual(titles(s).slice(2), ['ann: Call broken', 'bob: Call broken']);
  const { url, tag, body, options } = s.sent[0];
  assert.deepEqual([url, tag], ['https://site.test/c/1', 'call-1']);
  assert.match(body, /can no longer be kept/);
  assert.deepEqual(options.vapidDetails, { subject: 'https://site.test', ...VAPID });
  await s.wait(5);
  for (const table of ['follows', 'notices']) assert.equal(s.store.one(`SELECT count(*) AS n FROM ${table}`).n, 0, 'nothing is kept after the end');
});

test('a kept call, and a server that slept through the exit notice', async (t) => {
  const s = setup(t), kept = s.chain.open({ duration: DAY }), left = s.chain.open();
  await s.wait(5);
  for (const callId of [kept, left]) s.push.follow({ subscription: browser('ann'), callId });
  s.chain.exit(left);
  await s.wait(2 * DAY);
  assert.deepEqual(titles(s).sort(), ['ann: Call broken', 'ann: Kept']);
});

test('what the visitor already sees is not told', async (t) => {
  const s = setup(t), id = s.chain.open();
  s.chain.exit(id);
  await s.wait(5);
  s.push.follow({ subscription: browser('ann'), callId: String(id) });
  await s.wait(5);
  assert.deepEqual(titles(s), []);
  await s.wait(HOUR);
  assert.deepEqual(titles(s), ['ann: Call broken']);
  assert.throws(() => s.push.follow({ subscription: browser('bob'), callId: id }), { status: 409 });
});

test('after unfollow nothing comes', async (t) => {
  const s = setup(t), id = s.chain.open();
  await s.wait(5);
  s.push.follow({ subscription: browser('ann'), callId: id });
  s.push.unfollow({ subscription: browser('ann'), callId: id });
  s.chain.exit(id);
  await s.wait(HOUR + 5);
  assert.deepEqual(titles(s), []);
});

test('a busy push service is tried again, a browser that left is forgotten', async (t) => {
  const s = setup(t), id = s.chain.open();
  await s.wait(5);
  s.push.follow({ subscription: browser('ann'), callId: id });
  s.chain.exit(id);
  s.failWith = 503;
  await s.wait(5);
  await s.wait(5);
  assert.equal(s.sent.length, 1, 'not again at once');
  s.failWith = null;
  await s.wait(61);
  await s.wait(61);
  assert.equal(s.sent.length, 2);
  s.failWith = 410;
  await s.wait(HOUR);
  await s.wait(5 * HOUR);
  assert.equal(s.sent.length, 3);

  const next = s.chain.open(), other = s.chain.open();
  await s.wait(5);
  for (const callId of [next, other]) s.push.follow({ subscription: browser('gone'), callId });
  s.chain.exit(next);
  await s.wait(5);
  assert.equal(s.store.one('SELECT count(*) AS n FROM follows').n, 0, '410 ends every follow of this browser');
});

test('only real push services are ever contacted', async (t) => {
  const s = setup(t), callId = s.chain.open();
  await s.wait(5);
  const bad = [
    null, 5, {}, { endpoint: 'nothing', keys }, { endpoint: 'http://fcm.googleapis.com/x', keys }, { endpoint: 'https://127.0.0.1/x', keys },
    { endpoint: 'https://evil.com/fcm.googleapis.com', keys }, { endpoint: 'https://fcm.googleapis.com.evil.com/x', keys },
    { endpoint: 'https://fcm.googleapis.com@evil.com/x', keys }, { endpoint: 'https://fcm.googleapis.com:8080/x', keys }, browser('x'.repeat(1_000)),
    { endpoint: browser('a').endpoint }, { endpoint: browser('a').endpoint, keys: { p256dh: 'AA', auth: keys.auth } },
  ];
  for (const subscription of bad) assert.throws(() => s.push.follow({ subscription, callId }), { status: 400 }, JSON.stringify(subscription));
  for (const endpoint of ['https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/x', 'https://wns2-db5p.notify.windows.com/w/?token=x']) {
    s.push.follow({ subscription: { endpoint, keys }, callId });
  }
  for (const id of [undefined, 'x', 0, -1, 1.5]) assert.throws(() => s.push.follow({ subscription: browser('a'), callId: id }), { status: 400 });
  assert.throws(() => s.push.follow({ subscription: browser('a'), callId: 99 }), { status: 404 });
});

test('the key pair is made once and kept', () => {
  const folder = mkdtempSync(join(tmpdir(), 'still-holding-'));
  try {
    const made = loadVapidKeys(folder, {});
    assert.match(made.publicKey, /^[\w-]{87}$/);
    assert.deepEqual(loadVapidKeys(folder, {}), made);
    assert.deepEqual(loadVapidKeys(folder, { VAPID_PUBLIC_KEY: 'a', VAPID_PRIVATE_KEY: 'b' }), { publicKey: 'a', privateKey: 'b' });
  } finally {
    rmSync(folder, { recursive: true });
  }
});
