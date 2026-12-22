// Writes price samples into the feed: one in every 5 minute slot, at a moment that nobody can predict, and one more as
// soon as the price has moved. Until a sample has seen a move, the desk still trades at the old price.
import { randomInt } from 'node:crypto';
import { ABI, ADDR } from '../shared/chain.js';
import { SLOT } from './desk.js';

export const LOOK_EVERY = 30; // seconds
const MOVED = 2n; // percent
// The planned sample may take 25 seconds at half the usual price, and 288 a day cost half. One after a move, or again
// after a failure, is urgent.
const PLANNED_GWEI = '0.05', URGENT_GWEI = '0.1';

/** @param {{wallet: {send: Function}, client: import('viem').PublicClient}} parts */
export function createKeeper({ wallet, client }) {
  const feed = { address: ADDR.feed, abi: ABI.feed }, args = [ADDR.token];
  let due = 0; // unix seconds of the next planned sample
  let hasFailed = false; // the last one did not get onto the chain

  /** Is the price now 2% outside of what the newest slot has seen? */
  async function hasMoved() {
    const [spot, slots] = await client.multicall({
      allowFailure: false, contracts: [{ ...feed, functionName: 'spotE12', args }, { ...feed, functionName: 'slots', args }],
    });
    const { low, high } = slots.reduce((a, b) => (b.at > a.at ? b : a));
    return spot * 100n > high * (100n + MOVED) || spot * 100n < low * (100n - MOVED);
  }

  /** Runs every LOOK_EVERY seconds. After a failure the same sample is tried again in the next round. */
  async function round() {
    const now = Date.now() / 1000, isDue = now >= due;
    if (!isDue && !await hasMoved()) return;
    const gwei = isDue && !hasFailed ? PLANNED_GWEI : URGENT_GWEI;
    hasFailed = true;
    await wallet.send({ ...feed, functionName: 'poke', args }, gwei);
    hasFailed = false;
    // Not at the very end of the next slot, so that the transaction still lands in it.
    due = (Math.floor(now / SLOT) + 1) * SLOT + randomInt(SLOT - 90);
  }

  return { round };
}
