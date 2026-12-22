// Our server, from the browser. Every failure is an ApiError whose message can be shown as it is.
import { ADDR } from '../../../shared/addresses.js';

const BASE = import.meta.env.VITE_API_URL ?? '';

export class ApiError extends Error {
  /** @param {number} status 0 when there was no answer */
  constructor(message, status = 0) {
    super(message);
    this.name = 'ApiError'; // how errors.js knows it
    this.status = status;
  }
}

async function ask(path, { method = 'GET', body } = {}) {
  let answer;
  try {
    answer = await fetch(`${BASE}/v1${path}`, {
      method,
      signal: AbortSignal.timeout(10_000),
      ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError('We cannot reach our server right now. Check your connection and try again.');
  }
  if (answer.status === 204) return null;
  const data = await answer.json().catch(() => null);
  if (answer.ok && data) {
    if (data.vault === ADDR.vault) return data;
    throw new ApiError('Our server is being updated. Try again in a few minutes.'); // its call numbers belong to another vault
  }
  throw new ApiError(data?.error ?? 'Our server could not answer. Try again in a minute.', answer.status);
}

const enc = encodeURIComponent;

export const api = {
  calls: ({ filter = 'all', cursor = '' } = {}) => ask(`/calls?filter=${enc(filter)}&cursor=${enc(cursor)}`),
  call: (id) => ask(`/calls/${enc(id)}`),
  caller: (key) => ask(`/callers/${enc(key)}`),
  tokens: (query = '') => ask(`/tokens?q=${enc(query)}`),
  /** What outsiders would know about a lock of this wallet that starts now: { range }, for rangeOf. */
  range: (token, wallet) => ask(`/range/${enc(token)}/${enc(wallet)}`),
  health: () => ask('/health'),
  /** Both take { postUrl, signature } and give the changed call. */
  claim: (id, proof) => ask(`/calls/${enc(id)}/claim`, { method: 'POST', body: proof }),
  firstPost: (id, proof) => ask(`/calls/${enc(id)}/first-post`, { method: 'POST', body: proof }),
  pushKey: () => ask('/push/key'),
  subscribe: (subscription, callId) => ask('/push/subscribe', { method: 'POST', body: { subscription, callId } }),
  unsubscribe: (subscription, callId) => ask('/push/subscribe', { method: 'DELETE', body: { subscription, callId } }),
};
