// Links calls to X accounts. The post says "This is my call" with its code and the calling wallet signs the address of
// the post, so nobody can claim a call of somebody else, and no caller can link a post that only talks about the call.
// Posts are read through X's public embed service, without a key.
import { claimLine, parsePostUrl, postTimeMs, typedData } from '../shared/claim.js';
import { log } from './rpc.js';

const DAY = 86_400;
const BATCH = 20; // posts that are read again in one go
const DEAD_STATES = [3, 4]; // CallVault.State: NotOpened, TakenBack
const nowSec = () => Math.floor(Date.now() / 1000);

/** A refusal that the visitor may read. */
export class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };

/** The account and the words of a post, or null when it is gone. Throws when X does not answer. */
export async function readPost(url, fetcher = fetch) {
  const answer = await fetcher(`https://publish.x.com/oembed?omit_script=1&dnt=1&url=${encodeURIComponent(url)}`, {
    redirect: 'error', signal: AbortSignal.timeout(8_000),
  });
  if (answer.status === 404 || answer.status === 403) return null; // deleted, or the account is private
  if (!answer.ok) throw new Error(`X answered ${answer.status}`);
  const { author_url: author, html } = await answer.json();
  const handle = /^https:\/\/(?:x|twitter)\.com\/(\w{1,15})$/.exec(author)?.[1];
  if (!handle) throw new Error('X did not say whose post this is');
  // The post itself is the first paragraph. The author's display name comes after it and proves nothing.
  const words = /<p[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? '';
  const text = words.replace(/<br\s*\/?>/g, '\n').replace(/<[^>]*>/g, '').replace(/&(#39|\w+);/g, (whole, name) => ENTITIES[name] ?? whole);
  return { handle, text };
}

/** As whole words: the code of call 3 is not inside a longer one. Any space or new line between them is fine. */
const contains = (text, part) =>
  new RegExp(`(?<![A-Za-z0-9])${part.split(' ').map(RegExp.escape).join('\\s+')}(?![A-Za-z0-9])`, 'iu').test(text);

/** @param {{store: object, answers: object, client: import('viem').PublicClient, fetcher?: typeof fetch}} parts */
export function createPosts({ store, answers, client, fetcher }) {
  /** What both routes check: the call, the link, the signature, the post. */
  async function check(id, { postUrl, signature }) {
    const row = answers.findRow(id);
    if (!row) throw new Refused(404, 'We do not know this call yet. Wait a few seconds and try again.');
    if (DEAD_STATES.includes(row.state)) throw new Refused(409, 'This call did not open, so there is nothing to link.');
    const link = typeof postUrl === 'string' && parsePostUrl(postUrl);
    if (!link) throw new Refused(400, 'This is not a link to a post on X. It looks like https://x.com/name/status/123.');
    if (typeof signature !== 'string' || !/^0x([0-9a-f]{2})+$/i.test(signature)) throw new Refused(400, 'The signature is missing.');

    // Asks the chain too, because a smart contract wallet signs in its own way.
    const signed = await client.verifyTypedData({ address: row.caller, ...typedData(id, link.url), signature });
    if (!signed) await client.getBlock(); // a silent chain also says "not signed" for a contract wallet: then this fails too
    if (!signed) throw new Refused(403, 'This was not signed by the wallet that made the call.');

    const post = await readPost(link.url, fetcher).catch((error) => {
      log('a post could not be read:', error.message);
      throw new Refused(502, 'X is not answering right now. Try again in a minute.');
    });
    if (!post) throw new Refused(422, 'We cannot see this post. It may be deleted, or the account is private.');
    if (post.handle.toLowerCase() !== link.handle.toLowerCase()) {
      throw new Refused(422, `This post is by @${post.handle}. Copy the link from the post itself.`);
    }
    return { row, link, ...post, postedAt: Math.floor(postTimeMs(link.postId) / 1000) };
  }

  const save = (id, kind, { handle, link, postedAt }) => store.run(
    `INSERT INTO posts (call_id, kind, handle, url, posted_at, confirmed_at, checked_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
     ON CONFLICT (call_id, kind) DO UPDATE SET url = excluded.url, posted_at = excluded.posted_at, checked_at = excluded.checked_at, deleted = 0
     WHERE handle = excluded.handle`, // the first confirmation stays, and nobody can move the call to another account
    id, kind, handle, link.url, postedAt, nowSec());

  /** Reads a linked post again. An account can change its name, and then the link goes with the account. */
  async function look({ call_id: id, url, handle, deleted }) {
    let now = { url, handle, deleted };
    try {
      const post = await readPost(url, fetcher);
      now = post ? { url: url.replace(/(?<=x\.com\/)\w+/, post.handle), handle: post.handle, deleted: 0 } : { url, handle, deleted: 1 };
    } catch (error) {
      log('a post could not be checked again:', error.message);
    }
    store.run("UPDATE posts SET url = ?, handle = ?, deleted = ?, checked_at = ? WHERE call_id = ? AND kind = 'claim'", now.url, now.handle, now.deleted, nowSec(), id);
  }

  return {
    /** The post with the line of the call: from now on this call, and this wallet, belong to the X account. */
    async claim(id, body) {
      const proof = await check(id, body), line = claimLine(id, proof.row.caller);
      if (!contains(proof.text, line)) throw new Refused(422, `We did not find "${line}" in this post.`);
      if (proof.postedAt < proof.row.locked_at) throw new Refused(422, 'This post is older than the call. Post again after the lock.');
      // Does another wallet already have this name? Maybe its owner took a new one, and this is somebody else.
      await Promise.all(store.all(
        `SELECT posts.* FROM posts JOIN calls ON id = call_id WHERE kind = 'claim' AND handle = ? AND caller <> ? ORDER BY checked_at LIMIT ${BATCH}`,
        proof.handle, proof.row.caller).map(look));
      if (!save(id, 'claim', proof)) throw new Refused(409, `This call is already linked to @${answers.findRow(id).handle}.`);
    },

    /** An older post about the same token, so people see how long before the lock the caller talked about it. */
    async firstPost(id, body) {
      const proof = await check(id, body), { row, text } = proof;
      if (!row.handle) throw new Refused(409, 'Confirm your X account with the post that has the code first.');
      if (proof.handle.toLowerCase() !== row.handle.toLowerCase()) throw new Refused(422, `The first post must be by @${row.handle} too.`);
      if (!contains(text, row.symbol) && !contains(text, row.address)) throw new Refused(422, `This post does not mention ${row.symbol}.`);
      if (proof.postedAt >= row.claim_posted) throw new Refused(422, 'This post is not older than the one that confirmed your account.');
      save(id, 'first', proof);
    },

    /** Looks once a day whether the linked posts still exist, and whose they are. */
    async recheck() {
      const due = store.all(`SELECT * FROM posts WHERE kind = 'claim' AND checked_at < ? ORDER BY checked_at LIMIT ${BATCH}`, nowSec() - DAY);
      for (const post of due) await look(post);
    },
  };
}
