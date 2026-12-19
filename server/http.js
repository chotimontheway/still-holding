// The public API. Every answer is JSON, every refusal is { error: "a plain sentence" }. Request bodies are never logged.
import { createServer } from 'node:http';
import { isIPv6 } from 'node:net';
import { getAddress, isAddress } from 'viem';
import { ADDR } from '../shared/chain.js';
import { hadUsdc } from './indexer.js';
import { brief, log } from './rpc.js';
import { findStandardToken } from './tokens.js';
import { Refused } from './xpost.js';

const MAX_BODY = 4096;
const LIMITS = { GET: 600, POST: 30, CHAIN: 30 }; // requests a minute for one visitor. CHAIN: those that need a read of their own from the node
const REMEMBERED = 10_000; // wallets
const VAULT = getAddress(ADDR.vault);
const FILTERS = ['all', 'exits', 'holding', 'ended'];

/** Counts requests by visitor in steps of one minute. */
export function createLimiter(limits = LIMITS, now = Date.now) {
  let minute = 0, seen = new Map();
  return (visitor, kind) => {
    const current = Math.floor(now() / 60_000);
    if (current !== minute) [minute, seen] = [current, new Map()];
    const key = `${kind} ${visitor}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    if (seen.get(key) > limits[kind]) throw new Refused(429, 'Too many requests. Wait a minute and try again.');
  };
}

/** One IPv6 connection owns a whole /64 network, so all of it is one visitor. */
export function networkOf(address) {
  if (!isIPv6(address) || address.includes('.')) return address;
  const [left, right] = address.split('::').map((part) => part.split(':').filter(Boolean));
  const groups = right ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(':');
}

async function readBody(req) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MAX_BODY) throw new Refused(413, 'This is more than we accept.');
    parts.push(part);
  }
  try {
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* the same answer as for a body that is not an object */ }
  throw new Refused(400, 'We could not read this request.');
}

/**
 * @param {{store: object, client: import('viem').PublicClient, past: Function, answers: object, desk: object, posts: object, push: object,
 *   health: {state: Function}, origins: string[], trustProxy: boolean, siteKey?: string, limit?: Function}} parts
 *   siteKey: our own pages on Vercel send it. They share a few addresses, so the limits for one visitor are not for them.
 */
export function createApi({ store, client, past, answers, desk, posts, push, health, origins, trustProxy, siteKey, limit = createLimiter() }) {
  function calls(query) {
    const filter = query.get('filter') || 'all', cursor = query.get('cursor') || null;
    if (!FILTERS.includes(filter) || (cursor && !/^[0-2]\.-?\d{1,12}\.\d{1,12}$/.test(cursor))) throw new Refused(400, 'We do not know this list.');
    return answers.list({ filter, cursor: cursor?.split('.').map(Number) });
  }

  const call = (id) => {
    const answer = answers.one(Number(id));
    if (!answer) throw new Refused(404, 'There is no call with this number.');
    return answer;
  };

  function caller(text) {
    const key = text.replace(/^@/, '');
    if (!isAddress(key, { strict: false }) && !/^\w{1,15}$/.test(key)) throw new Refused(400, 'This is not a wallet address or an X name.');
    return answers.caller(key);
  }

  async function tokens(query, visitor) {
    const text = (query.get('q') ?? '').trim().replace(/^\$/, '').slice(0, 80);
    const found = answers.tokens(text);
    if (!found.length && isAddress(text, { strict: false })) {
      limit(visitor, 'CHAIN');
      const token = await findStandardToken(client, past, text);
      if (token) found.push(token);
    }
    return { tokens: await Promise.all(found.map(withDesk)) };
  }

  async function withDesk(token) {
    if (token.address !== getAddress(ADDR.token)) return { ...token, desk: null, priceE12: null };
    const priceE12 = await desk.state().then((state) => state.spotE12, () => null);
    return { ...token, desk: getAddress(ADDR.desk), priceE12 };
  }

  async function deskOf(token) {
    if (![ADDR.token, ADDR.cToken].some((address) => address.toLowerCase() === token.toLowerCase())) {
      throw new Refused(404, 'There is no private desk for this token yet.');
    }
    const { spotE12, ...answer } = await desk.state();
    return answer;
  }

  const olderUsdc = new Map(); // wallet -> did it hold encrypted USDC before our first block? That never changes.

  /** What outsiders would know about a lock of this wallet that starts now. */
  async function range(token, wallet, visitor) {
    if (!isAddress(wallet, { strict: false })) throw new Refused(400, 'This is not a wallet address.');
    const key = getAddress(wallet);
    if (!olderUsdc.has(key)) {
      limit(visitor, 'CHAIN');
      if (olderUsdc.size >= REMEMBERED) olderUsdc.clear();
      await hadUsdc(past, key).then((had) => olderUsdc.set(key, had), () => {});
    }
    // When no node answers about that old block we do not know, and that means an upper limit is not shown.
    const answer = answers.rangeNow(key, token, olderUsdc.get(key) ?? true);
    if (!answer) throw new Refused(404, 'We do not know this encrypted token yet.');
    return answer;
  }

  const routes = [
    ['GET', /^\/v1\/health$/, health.state],
    ['GET', /^\/v1\/calls$/, (_, query) => calls(query)],
    ['GET', /^\/v1\/calls\/(\d{1,12})$/, ([id]) => call(id)],
    ['GET', /^\/v1\/callers\/([^/]+)$/, ([key]) => caller(key)],
    ['GET', /^\/v1\/tokens$/, (_, query, __, visitor) => tokens(query, visitor)],
    ['GET', /^\/v1\/desk\/([^/]+)$/, ([token]) => deskOf(token)],
    ['GET', /^\/v1\/range\/([^/]+)\/([^/]+)$/, ([token, wallet], _, __, visitor) => range(token, wallet, visitor)],
    ['GET', /^\/v1\/push\/key$/, () => ({ key: push.publicKey })],
    ['POST', /^\/v1\/calls\/(\d{1,12})\/claim$/, async ([id], _, body) => { await posts.claim(Number(id), body); return { call: call(id).call }; }],
    ['POST', /^\/v1\/calls\/(\d{1,12})\/first-post$/, async ([id], _, body) => { await posts.firstPost(Number(id), body); return { call: call(id).call }; }],
    ['POST', /^\/v1\/push\/subscribe$/, (_, __, body) => push.follow(body)],
    ['DELETE', /^\/v1\/push\/subscribe$/, (_, __, body) => push.unfollow(body)],
  ];

  async function answer(req, visitor) {
    if (!URL.canParse(req.url, 'http://localhost')) throw new Refused(400, 'We could not read this address.');
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const path = routes.filter(([, pattern]) => pattern.test(pathname));
    const route = path.find(([method]) => method === req.method);
    if (!route) throw path.length ? new Refused(405, 'This address does not work that way.') : new Refused(404, 'There is nothing at this address.');
    const [method, pattern, handler] = route;
    let parts;
    try { parts = pattern.exec(pathname).slice(1).map(decodeURIComponent); } catch { throw new Refused(400, 'We could not read this address.'); }
    const body = method === 'GET' ? null : await readBody(req);
    if (!store.head()) throw new Refused(503, 'We are still reading the chain. Try again in a minute.');
    const data = await handler(parts, searchParams, body, visitor);
    return data && { vault: VAULT, ...data }; // call numbers mean nothing without their vault
  }

  /** Behind our own proxy the last entry is the visitor, as the proxy saw it. Everything before it can be invented. */
  const visitorOf = (req) => networkOf((trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress);

  return createServer(async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(data === undefined ? undefined : JSON.stringify(data));
    };
    res.setHeader('vary', 'origin');
    if (origins.includes(req.headers.origin)) {
      res.setHeader('access-control-allow-origin', req.headers.origin);
      res.setHeader('access-control-allow-methods', 'GET, POST, DELETE');
      res.setHeader('access-control-allow-headers', 'content-type');
      res.setHeader('access-control-max-age', '86400');
    }
    try {
      if (req.method === 'OPTIONS') return send(204);
      const visitor = visitorOf(req);
      if (!siteKey || req.headers['x-site-key'] !== siteKey) limit(visitor, req.method === 'GET' ? 'GET' : 'POST');
      const data = await answer(req, visitor);
      send(data === undefined ? 204 : 200, data);
    } catch (error) {
      if (error instanceof Refused) {
        if (!req.complete) res.setHeader('connection', 'close'); // the rest of a refused body is not read
        return send(error.status, { error: error.message });
      }
      log(`${req.method} failed:`, brief(error));
      send(502, { error: 'We cannot read the chain right now. Try again in a minute.' });
    }
  });
}
