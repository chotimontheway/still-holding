// What needs a person: an empty gas wallet, a call nobody answers, a desk that runs out. GET /v1/health shows it to a
// watcher outside, and the log gets a line when it changes.
import { formatEther, parseEther } from 'viem';
import { words } from '../shared/format.js';
import { CHECK_WINDOW } from '../shared/status.js';
import { log } from './rpc.js';

const OLD_CHAIN = 120, OLD_SAMPLE = 600, LATE_ANSWER = 300, LATE_FACTS = 900; // seconds
const OLD_EVENTS = 2_000; // blocks, about 15 minutes
const FEW_ORDERS = 10;
// Not 'moving': anybody can cause that for a moment.
const PAUSED = { warming: 'it has too few price samples', stale: 'it has no fresh price' };
const LOW_GAS = parseEther('0.005'); // about 2 days of price samples

/** @param {{store: object, client: import('viem').PublicClient, desk: object, isRelayerUp: () => boolean, wallets: string[]}} parts */
export function createHealth({ store, client, desk, isRelayerUp, wallets }) {
  let problems = ['Not checked yet.'], known = null, lastPokeAt = null;

  /** Runs once a minute. When the chain does not answer, the age of our data says so. */
  async function round() {
    const now = Math.floor(Date.now() / 1000), found = new Map(); // what it is about -> a sentence. Its numbers may change each minute.
    const state = await desk.state();
    lastPokeAt = state.lastPokeAt;
    if (now - lastPokeAt > OLD_SAMPLE) found.set('samples', `The last price sample is from ${new Date(lastPokeAt * 1000).toISOString()}.`);
    if (PAUSED[state.paused]) found.set('paused', `The desk is paused (${state.paused}), because ${PAUSED[state.paused]}.`);
    for (const [side, left] of [['buy', state.buyOrdersLeft], ['sell', state.sellOrdersLeft]]) {
      if (left !== null && left < FEW_ORDERS) found.set(side, `The desk has ${left} ${side} orders left. Fill it up with scripts/01-deploy.mjs --orders 60.`);
    }
    for (const address of wallets) {
      const balance = await client.getBalance({ address });
      if (balance < LOW_GAS) found.set(address, `The gas wallet ${address} holds only ${formatEther(balance)} tBNB.`);
    }
    const waiting = store.one('SELECT id, locked_at FROM calls WHERE state = 1 AND locked_at BETWEEN ? AND ? ORDER BY id LIMIT 1', now - CHECK_WINDOW, now - LATE_ANSWER);
    if (waiting) found.set(`answer ${waiting.id}`, `Call ${waiting.id} has waited for its answer for ${words(now - waiting.locked_at)}.`);
    const half = store.one('SELECT id FROM calls WHERE state = 2 AND answered_at < ? AND (price_e12 IS NULL OR had_usdc IS NULL) ORDER BY id LIMIT 1', now - LATE_FACTS);
    if (half) found.set(`facts ${half.id}`, `Call ${half.id} misses a fact from an old block: what its minimum was worth, or where its tokens came from.`);
    const behind = store.head().block - (store.meta('events') ?? 0);
    if (behind > OLD_EVENTS) found.set('history', `The history of the calls is ${behind} blocks behind.`);
    if (!isRelayerUp()) found.set('relayer', "Zama's relayer does not answer.");

    problems = [...found.values()];
    const about = [...found.keys()].join();
    if (about !== known) log(problems.length ? `ALARM: ${problems.join(' ')}` : 'all is well');
    known = about;
  }

  function state() {
    const { block, time } = store.head(), lagSeconds = Math.max(0, Math.floor(Date.now() / 1000) - time);
    return { ok: lagSeconds < OLD_CHAIN && !problems.length, block, blockTime: time, lagSeconds, relayerOk: isRelayerUp(), lastPokeAt, problems };
  }

  return { round, state };
}
