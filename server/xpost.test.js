import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { claimLine, codeOf, typedData } from '../shared/claim.js';
import { createAnswers } from './answers.js';
import { createIndexer } from './indexer.js';
import { createPosts, readPost } from './xpost.js';
import { CALLER, DAY, DESK_TERMS, HOUR, STRANGER, T0, account, emptyStore, fakeChain } from './testing.js';

/** The post number that X would give at this second. */
const postId = (seconds) => String((BigInt(seconds) * 1000n - 1288834974657n) << 22n);
const embed = (handle, text) => Response.json({
  author_url: `https://x.com/${handle}`, author_name: `SH-1-ZZZZZZZZ ${handle}`, html: `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">${text}</p>&mdash; ${handle} (@${handle}) <a href="#">March 21, 2027</a></blockquote>`,
});

async function setup(t) {
  const chain = fakeChain(), store = emptyStore(), posts = new Map(), asked = [];
  t.mock.timers.enable({ apis: ['Date'], now: T0 * 1000 });
  t.mock.method(console, 'log', () => {}); // the server writes its log there
  const indexer = createIndexer({ client: chain.client, store, deskTerms: async () => DESK_TERMS });
  const answers = createAnswers(store);
  const s = {
    chain, store, answers, asked, posts,
    service: createPosts({
      store, answers, client: chain.client,
      async fetcher(url) {
        asked.push(url);
        const post = posts.get(new URL(url).searchParams.get('url'));
        return typeof post === 'function' ? post() : post ? embed(post.handle, post.text) : new Response('', { status: 404 });
      },
    }),
    async wait(seconds) { chain.wait(seconds); t.mock.timers.setTime(chain.time() * 1000); await indexer.round(); },
    /** Puts a post on the fake X. */
    publish(handle, text, at = chain.time()) {
      const url = `https://x.com/${handle}/status/${postId(at)}`;
      posts.set(url, { handle, text });
      return url;
    },
    sign: (id, url, signer = account) => signer.signTypedData(typedData(id, url)),
    async claim(id, url, signer) { return s.service.claim(id, { postUrl: `${url}?s=20`, signature: await s.sign(id, url, signer) }); },
    x: (id) => answers.one(id).call.x,
  };
  return s;
}
const refused = (status, words) => (error) => { assert.equal(error.status, status); assert.match(error.message, words); return true; };

test('a post with the code, signed by the caller, links the call', async (t) => {
  const s = await setup(t), id = s.chain.open();
  await s.wait(HOUR);
  const url = s.publish('Nam_Calls', `Locked $PLUM for 7 days.<br>This is my<br>call: ${codeOf(id, CALLER)}`);
  await s.claim(id, url);
  assert.deepEqual(s.x(id), { handle: 'Nam_Calls', postUrl: url, postedAt: s.chain.time(), confirmedAt: s.chain.time(), late: false, deleted: false });
  assert.deepEqual(s.asked, [`https://publish.x.com/oembed?omit_script=1&dnt=1&url=${encodeURIComponent(url)}`]);
});

test('a silent chain is not a wrong signature', async (t) => {
  const s = await setup(t), id = s.chain.open();
  await s.wait(60);
  s.chain.down = true;
  const stranger = privateKeyToAccount(generatePrivateKey());
  await assert.rejects(s.claim(id, s.publish('nam', claimLine(id, CALLER)), stranger), /the node is down/);
});

test('nobody else can claim it', async (t) => {
  const s = await setup(t), id = s.chain.open();
  await s.wait(60);
  const code = claimLine(id, CALLER), url = s.publish('thief', code), mine = s.publish('nam', code), other = s.publish('nam', 'hello', s.chain.time() + 1);
  await assert.rejects(s.claim(id, url, privateKeyToAccount(generatePrivateKey())), refused(403, /not signed by the wallet/));
  const signature = await s.sign(id, mine);
  await assert.rejects(s.service.claim(id, { postUrl: url, signature }), refused(403, /not signed/), 'a signature is for one post');
  await assert.rejects(s.claim(id, other), refused(422, /did not find "This is my call: SH-1-/));
  assert.equal(s.asked.length, 1, 'X is only asked after the signature is right');
  assert.equal(s.x(id), null);
});

test('the line must be in the words of the post, whole, and the link must name the author', async (t) => {
  const s = await setup(t), id = s.chain.open();
  await s.wait(60);
  const code = claimLine(id, CALLER);
  const critic = s.publish('critic', `Careful with this caller, ${codeOf(id, CALLER)} looks bad`);
  await assert.rejects(s.claim(id, critic), refused(422, /did not find/), 'talking about a call does not make it yours');
  await assert.rejects(s.claim(id, s.publish('nam', `${code}X`)), refused(422, /did not find/));
  const url = s.publish('someone', code);
  s.posts.set(url, { handle: 'nam', text: code }); // X opens a post under any name in the link
  await assert.rejects(s.claim(id, url), refused(422, /This post is by @nam/));
  s.posts.set(url, () => Response.json({ author_url: 'https://x.com/someone', html: `<p>hello</p>&mdash; ${code} (@someone)` }));
  await assert.rejects(s.claim(id, url), refused(422, /did not find/), 'a display name is not the post');
});

test('bad input and missing things are refused in plain words', async (t) => {
  const s = await setup(t), id = s.chain.open(), dead = s.chain.lock();
  s.chain.answer(dead, false);
  await s.wait(60);
  const signature = `0x${'ab'.repeat(65)}`, url = s.publish('nam', 'x');
  await assert.rejects(s.service.claim(99, { postUrl: url, signature }), refused(404, /do not know this call/));
  await assert.rejects(s.service.claim(dead, { postUrl: url, signature }), refused(409, /did not open/));
  for (const postUrl of [undefined, 7, {}, 'https://evil.com/a/status/1', 'https://x.com/nam']) {
    await assert.rejects(s.service.claim(id, { postUrl, signature }), refused(400, /not a link to a post/));
  }
  for (const bad of [undefined, 5, 'abc', '0x', '0x123']) await assert.rejects(s.service.claim(id, { postUrl: url, signature: bad }), refused(400, /signature is missing/));
  await assert.rejects(s.service.claim(id, { postUrl: url, signature }), refused(403, /not signed/));
  assert.equal(s.asked.length, 0);
});

test('a post from before the lock, a deleted post, and X being down', async (t) => {
  const s = await setup(t), id = s.chain.open();
  await s.wait(60);
  const code = claimLine(id, CALLER);
  await assert.rejects(s.claim(id, s.publish('nam', code, T0 - 1)), refused(422, /older than the call/));
  await assert.rejects(s.claim(id, `https://x.com/nam/status/${postId(s.chain.time())}`), refused(422, /cannot see this post/));
  const url = s.publish('nam', code);
  for (const broken of [() => new Response('', { status: 500 }), () => new Response('<html>', { status: 200 }), () => { throw new Error('no route'); }]) {
    s.posts.set(url, broken);
    await assert.rejects(s.claim(id, url), refused(502, /X is not answering/));
  }
});

test('a call stays with its first account, which may replace a deleted post', async (t) => {
  const s = await setup(t), id = s.chain.open();
  await s.wait(60);
  const code = claimLine(id, CALLER), first = s.publish('nam', code);
  await s.claim(id, first);
  const confirmedAt = s.chain.time();
  await s.wait(HOUR);
  await assert.rejects(s.claim(id, s.publish('friend', code)), refused(409, /already linked to @nam/));
  const second = s.publish('nam', code);
  await s.claim(id, second);
  assert.deepEqual([s.x(id).postUrl, s.x(id).confirmedAt], [second, confirmedAt]);
});

test('linked late: after 24 hours, after half the time, or after an exit', async (t) => {
  const s = await setup(t), link = async (id) => { await s.claim(id, s.publish('nam', claimLine(id, CALLER))); return s.x(id).late; };
  const unlink = () => s.store.run('DELETE FROM posts');
  const week = s.chain.open(), day = s.chain.open({ duration: DAY }), leaving = s.chain.open();
  await s.wait(12 * HOUR - 4);
  assert.equal(await link(day), false, 'exactly half of one day');
  unlink();
  await s.wait(1);
  assert.equal(await link(day), true);
  unlink();
  s.chain.exit(leaving);
  await s.wait(1);
  assert.equal(await link(leaving), true);
  unlink();
  await s.wait(12 * HOUR - 4);
  assert.equal(await link(week), false, 'exactly 24 hours');
  unlink();
  await s.wait(1);
  assert.equal(await link(week), true);
});

test('a profile counts what was linked in time, shows everything, and cannot hide a broken call', async (t) => {
  const s = await setup(t);
  const second = privateKeyToAccount(generatePrivateKey());
  const kept = s.chain.open({ duration: 2 * DAY }), broken = s.chain.open(), refusedCall = s.chain.lock();
  s.chain.answer(refusedCall, false);
  const winner = s.chain.open({ caller: second.address, duration: 2 * DAY });
  await s.wait(HOUR);
  await s.claim(kept, s.publish('nam', claimLine(kept, CALLER)));
  s.chain.exit(broken);
  await s.wait(3 * DAY);
  await s.claim(winner, s.publish('nam', claimLine(winner, second.address)), second); // only after it went well
  const open = s.chain.open(); // a later call of a linked wallet needs no post of its own to count
  await s.wait(5);

  const { counts, wallets, handle, calls, confirmedAt, longestKept } = s.answers.caller('NAM');
  assert.deepEqual(counts, { kept: 1, open: 1, broken: 1, late: 1, notOpened: 1 });
  assert.equal(longestKept, 2 * DAY);
  assert.deepEqual([handle, new Set(wallets), confirmedAt], ['nam', new Set([CALLER, second.address]), s.x(kept).confirmedAt]);
  assert.deepEqual(calls.map(({ id }) => id), [open, winner, refusedCall, broken, kept]);

  assert.deepEqual(s.answers.caller(second.address).counts, { kept: 0, open: 0, broken: 0, late: 1, notOpened: 0 });
  assert.deepEqual(s.answers.caller(STRANGER).calls, []);
  assert.deepEqual(s.answers.caller('nobody').wallets, []);
});

test('an older post about the token, by the same account only', async (t) => {
  const s = await setup(t), id = s.chain.open();
  await s.wait(HOUR);
  const first = async (url) => s.service.firstPost(id, { postUrl: url, signature: await s.sign(id, url) });
  const early = s.publish('nam', 'I am buying <a href="https://x.com/search">$plum</a> &amp; more', T0 - 4 * HOUR);
  await assert.rejects(first(early), refused(409, /Confirm your X account/));
  await s.claim(id, s.publish('nam', claimLine(id, CALLER)));
  await assert.rejects(first(s.publish('friend', '$PLUM', T0 - HOUR)), refused(422, /by @nam too/));
  await assert.rejects(first(s.publish('nam', 'good PLUMBER', T0 - HOUR)), refused(422, /does not mention PLUM/));
  await assert.rejects(first(s.publish('nam', '$PLUM again', s.chain.time() + 60)), refused(422, /not older/));
  await first(early);
  assert.deepEqual(s.answers.one(id).call.firstPost, { postUrl: early, postedAt: T0 - 4 * HOUR });
  assert.deepEqual(s.answers.one(id).timeline.map(({ kind }) => kind), ['firstPost', 'locked', 'opened', 'xPost']);
  await first(s.publish('nam', `look at ${s.answers.one(id).call.token.address}`, T0 - 5 * HOUR));
});

test('a deleted post is noticed once a day, and an outage of X changes nothing', async (t) => {
  const s = await setup(t), id = s.chain.open();
  await s.wait(60);
  const url = s.publish('nam', claimLine(id, CALLER)), post = s.posts.get(url);
  await s.claim(id, url);
  s.asked.length = 0;
  await s.service.recheck();
  assert.equal(s.asked.length, 0, 'checked a moment ago');
  const after = async (change) => { s.posts.set(url, change); await s.wait(DAY + 1); await s.service.recheck(); return s.x(id).deleted; };
  assert.equal(await after(() => new Response('', { status: 503 })), false);
  assert.equal(await after(undefined), true);
  assert.equal(await after(() => new Response('', { status: 503 })), true);
  assert.equal(await after(post), false);
});

test('a new owner of an X name does not get the calls of the old one', async (t) => {
  const s = await setup(t), second = privateKeyToAccount(generatePrivateKey());
  const old = s.chain.open(), other = s.chain.open({ caller: second.address });
  await s.wait(60);
  const url = s.publish('goodkol', claimLine(old, CALLER));
  await s.claim(old, url);
  s.posts.set(url, { handle: 'goodkol_new', text: claimLine(old, CALLER) }); // the account took another name
  await s.wait(60);
  await s.claim(other, s.publish('goodkol', claimLine(other, second.address)), second);
  assert.deepEqual(s.answers.caller('goodkol').wallets, [second.address]);
  assert.deepEqual(s.answers.caller('goodkol_new').wallets, [CALLER]);
  assert.equal(s.x(old).postUrl, url.replace('goodkol', 'goodkol_new'));
});

test('a name with HTML in a post stays text', async () => {
  const post = await readPost('https://x.com/a/status/1', async () => embed('a', 'one &lt;b&gt; &amp;amp; &#39;two&#39;<br>three'));
  assert.deepEqual(post, { handle: 'a', text: "one <b> &amp; 'two'\nthree" });
});
