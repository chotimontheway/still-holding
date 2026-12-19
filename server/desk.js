// Live numbers of the private desk: prices, orders left, and why it is paused.
import { getAddress } from 'viem';
import { ABI, ADDR } from '../shared/chain.js';
import { refusal } from './rpc.js';

export const SLOT = 300; // seconds, as in PriceFeed.sol: one sample in each slot
const SLOTS = 6; // and the last 6 count
const PAUSED = { PriceMovingTooFast: 'moving', PriceStale: 'stale', NotEnoughSamples: 'warming' };
const FRESH_MS = 5_000;

export function createDesk(client) {
  const desk = { address: ADDR.desk, abi: ABI.desk }, feed = { address: ADDR.feed, abi: ABI.feed };
  let terms, last = { at: 0 };

  /** Fixed when the desk was deployed. */
  const readTerms = async () => {
    const [cToken, capUnits, orderFee, spreadBps] = await client.multicall({
      allowFailure: false,
      contracts: ['cToken', 'capUnits', 'orderFee', 'SPREAD_BPS'].map((functionName) => ({ ...desk, functionName })),
    });
    return { cToken, capUnits: String(capUnits), orderFee: String(orderFee), spreadBps: Number(spreadBps) };
  };

  async function read() {
    const { capUnits, orderFee, spreadBps } = await api.terms();
    const block = await client.getBlock();
    const results = await client.multicall({
      blockNumber: block.number,
      contracts: [
        { ...desk, functionName: 'buyPriceE12' }, { ...desk, functionName: 'sellPriceE12' },
        { ...desk, functionName: 'buyOrdersLeft' }, { ...desk, functionName: 'sellOrdersLeft' },
        { ...feed, functionName: 'slots', args: [ADDR.token] }, { ...feed, functionName: 'spotE12', args: [ADDR.token] },
      ],
    });
    for (const { error } of results) if (error && refusal(error) === null) throw error; // no answer is not a pause
    const [buyPriceE12, sellPriceE12, buyOrdersLeft, sellOrdersLeft, slots, spotE12] =
      results.map(({ result }) => (typeof result === 'bigint' ? String(result) : result ?? null));
    const why = results.slice(0, 2).find(({ error }) => error);
    const now = Math.floor(Number(block.timestamp) / SLOT);
    return {
      desk: getAddress(ADDR.desk), capUnits, spreadBps, orderFee, buyPriceE12, sellPriceE12,
      buyOrdersLeft: Number(buyOrdersLeft),
      sellOrdersLeft: sellOrdersLeft && Number(sellOrdersLeft), // counted at the sell price, so unknown without one
      lastPokeAt: Math.max(...slots.map(({ at }) => at)),
      samples: slots.filter(({ at, index }) => at && now - index < SLOTS).length,
      // A closed market has no price at all, for a trader that is the same as an old one.
      paused: why ? PAUSED[refusal(why.error)] ?? 'stale' : null,
      spotE12,
    };
  }

  const api = {
    terms: () => (terms ??= readTerms().catch((error) => { terms = undefined; throw error; })),
    /** Answers from the same few seconds share one read. */
    state() {
      if (Date.now() - last.at > FRESH_MS) {
        const reading = read();
        last = { at: Date.now(), reading };
        reading.catch(() => { if (last.reading === reading) last = { at: 0 }; });
      }
      return last.reading;
    },
  };
  return api;
}
