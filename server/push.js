// Browser notices when a followed call changes: exit announced, broken, kept. No account, no name, only the browser's push address.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { describe, metaOf, statusAt } from '../shared/status.js';
import { toCall } from './answers.js';
import { log } from './rpc.js';
import { Refused } from './xpost.js';

const TELL = new Set(['ExitAnnounced', 'Broken', 'Kept']);
const OVER = new Set(['Broken', 'Kept', 'NotOpened', 'TakenBack']);
const TRIES = 5;
const FOLLOWS_PER_BROWSER = 200;
const LONGEST_ADDRESS = 1_000; // characters, real ones are shorter
const AT_ONCE = 100; // notices on their way at the same time
// The push services of Chrome and Edge, Firefox, Safari and Windows. We never send a request to any other host.
const HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)+notify\.windows\.com)$/;

/** The server's own key pair. Made once and kept, because every subscription is tied to it. */
export function loadVapidKeys(dataDir, env = process.env) {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  const file = join(dataDir, 'vapid.json');
  if (!existsSync(file)) writeFileSync(file, JSON.stringify(generateVAPIDKeys()), { mode: 0o600 });
  return JSON.parse(readFileSync(file, 'utf8'));
}

const isBytes = (text, length) => typeof text === 'string' && /^[\w-]+=*$/.test(text) && Buffer.from(text, 'base64url').length === length;

function readSubscription(value) {
  const { endpoint, keys } = value ?? {};
  const url = typeof endpoint === 'string' && URL.canParse(endpoint) ? new URL(endpoint) : null;
  if (url?.protocol !== 'https:' || url.href.length > LONGEST_ADDRESS || url.port || !HOSTS.test(url.hostname) || !isBytes(keys?.p256dh, 65) || !isBytes(keys?.auth, 16)) {
    throw new Refused(400, 'This browser gave us an address for notices that we cannot use.');
  }
  return { endpoint: url.href, keys: JSON.stringify({ p256dh: keys.p256dh, auth: keys.auth }) };
}

/** @param {{store: object, answers: object, siteUrl: string, vapid: {publicKey: string, privateKey: string}, send?: typeof sendNotification}} parts */
export function createPush({ store, answers, siteUrl, vapid, send = sendNotification }) {
  const contact = siteUrl.startsWith('https:') ? siteUrl : 'mailto:local@example.com'; // push services want one of these two
  const nowSec = () => Math.floor(Date.now() / 1000);

  const statusOf = (row) => statusAt({ state: row.state, deadline: row.deadline, exitAt: row.exit_at }, store.head().time);

  function follow(body) {
    const { endpoint, keys } = readSubscription(body.subscription), row = answers.findRow(readId(body.callId));
    if (!row) throw new Refused(404, 'We do not know this call.');
    const status = statusOf(row);
    if (OVER.has(status)) throw new Refused(409, 'This call has ended, so there is nothing left to tell you.');
    if (store.one('SELECT count(*) AS n FROM follows WHERE endpoint = ?', endpoint).n >= FOLLOWS_PER_BROWSER) {
      throw new Refused(409, `This browser already follows ${FOLLOWS_PER_BROWSER} calls.`);
    }
    store.run('INSERT OR REPLACE INTO follows VALUES (?, ?, ?)', row.id, endpoint, keys);
    // What the visitor sees on the page right now is no news.
    if (TELL.has(status)) store.run('INSERT OR IGNORE INTO notices VALUES (?, ?, ?, ?, 0, NULL)', row.id, status, endpoint, keys);
  }

  function unfollow(body) {
    const { endpoint } = readSubscription(body.subscription), id = readId(body.callId);
    store.run('DELETE FROM follows WHERE call_id = ? AND endpoint = ?', id, endpoint);
    store.run('UPDATE notices SET next_try = NULL WHERE call_id = ? AND endpoint = ?', id, endpoint);
  }

  const readId = (id) => {
    if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) throw new Refused(400, 'Which call do you want to follow?');
    return Number(id);
  };

  /** Writes down who has to hear what. The key of the table makes every notice a single one, also after a restart. */
  function collect() {
    for (const { call_id: id } of store.all('SELECT DISTINCT call_id FROM follows')) {
      const status = statusOf(answers.findRow(id));
      store.transaction(() => {
        if (TELL.has(status)) {
          store.run('INSERT OR IGNORE INTO notices SELECT call_id, ?, endpoint, keys, 0, 0 FROM follows WHERE call_id = ?', status, id);
        }
        if (OVER.has(status)) store.run('DELETE FROM follows WHERE call_id = ?', id);
      });
    }
    // A finished notice is only kept to not send it twice. Without followers the push addresses in it are of no use.
    store.run('DELETE FROM notices WHERE next_try IS NULL AND call_id NOT IN (SELECT call_id FROM follows)');
  }

  async function deliver({ call_id: id, status, endpoint, keys, tries }) {
    const where = 'WHERE call_id = ? AND status = ? AND endpoint = ?';
    // Planned before sending, so that a crash in between cannot start an endless loop.
    const again = tries + 1 < TRIES ? nowSec() + 60 * 4 ** tries : null;
    store.run(`UPDATE notices SET tries = tries + 1, next_try = ? ${where}`, again, id, status, endpoint);

    const now = store.head().time, call = toCall(answers.findRow(id), now);
    if (call.status === status) { // an exit notice that is sent after the exit would be wrong
      const { title, summary } = describe(call, metaOf(call), now);
      try {
        await send({ endpoint, keys: JSON.parse(keys) }, JSON.stringify({ title, body: summary, url: `${siteUrl}/c/${id}`, tag: `call-${id}` }), {
          vapidDetails: { subject: contact, ...vapid }, TTL: 86_400, urgency: 'high', timeout: 10_000,
        });
      } catch (error) {
        if (error.statusCode !== 404 && error.statusCode !== 410) {
          log('a notice was not delivered:', error.statusCode ?? error.code ?? error.message);
          return;
        }
        store.run('DELETE FROM follows WHERE endpoint = ?', endpoint); // the browser gave this address up
      }
    }
    store.run(`UPDATE notices SET next_try = NULL ${where}`, id, status, endpoint);
  }

  return {
    publicKey: vapid.publicKey, follow, unfollow,
    async round() {
      if (!store.head()) return;
      collect();
      const waiting = store.all('SELECT * FROM notices WHERE next_try <= ? LIMIT 1000', nowSec());
      for (let i = 0; i < waiting.length; i += AT_ONCE) await Promise.all(waiting.slice(i, i + AT_ONCE).map(deliver));
    },
  };
}
