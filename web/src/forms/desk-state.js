// What the private desk says in public: prices, limits, and why it is closed when it is.
import { ABI, ADDR } from '../../../shared/chain.js';
import { words } from '../../../shared/format.js';
import { notice } from '../ui/parts.js';
import { refusalOf } from '../errors.js';
import { chain } from '../wallet.js';

/** Everything public about the desk at this moment. A paused side has `price: null` and the reason. */
export async function readDesk() {
  const desk = { address: ADDR.desk, abi: ABI.desk }, feed = { address: ADDR.feed, abi: ABI.feed };
  const [cap, fee, spreadBps, perWallet, buyPrice, buyLeft, sellPrice, sellLeft, supply, slots, slot, minSlots, maxAge, gapBps] = await chain.multicall({
    contracts: [
      ...['capUnits', 'orderFee', 'SPREAD_BPS', 'ORDERS_PER_WALLET', 'buyPriceE12', 'buyOrdersLeft', 'sellPriceE12', 'sellOrdersLeft'].map((functionName) => ({ ...desk, functionName })),
      { address: ADDR.factory, abi: ABI.factory, functionName: 'infoOf', args: [ADDR.cToken] },
      { ...feed, functionName: 'slots', args: [ADDR.token] },
      ...['SLOT', 'MIN_SLOTS', 'MAX_AGE', 'MAX_GAP_BPS'].map((functionName) => ({ ...feed, functionName })),
    ],
  });
  if (cap.error) throw cap.error;
  const side = (price, left) => ({ price: price.result ?? null, left: left.result ?? null, refusal: price.error ? refusalOf(price.error)?.errorName : null });
  return {
    cap: cap.result, fee: fee.result, spreadBps: spreadBps.result, perWallet: perWallet.result, supply: supply.result.supplyUnits,
    buy: side(buyPrice, buyLeft), sell: side(sellPrice, sellLeft),
    checkedAt: Math.max(...slots.result.map(({ at }) => at)),
    slot: slot.result, minSlots: minSlots.result, maxAge: maxAge.result, gapBps: gapBps.result,
  };
}

/** Why the desk takes no order right now, as a notice, or ''. */
export function closed(desk, side, symbol, ordersUsed) {
  const { price, refusal, left } = desk[side], percentOf = (bps) => `${Number(bps) / 100}%`;
  const say = (title, text, html) => notice({ title, text, html });
  if (price === null) {
    if (refusal === 'PriceMovingTooFast') return say('The desk is paused.', `The price now is more than ${percentOf(desk.gapBps)} away from the ${side === 'buy' ? 'highest' : 'lowest'} recent price. One odd price is enough for that. The desk opens again by itself, mostly within ${words(Number(desk.maxAge))}.`);
    if (refusal === 'PriceStale') return say('The desk is paused.', `It has had no new price for ${words(Number(desk.maxAge))}. It opens again by itself when prices come in.`);
    if (refusal === 'NotEnoughSamples') return say('The desk is warming up.', `It needs about ${words(Number((desk.minSlots - 1n) * desk.slot) + 60)} of prices. It opens by itself.`);
    return say('The desk is paused.', 'It has no price for this token right now.');
  }
  if (left === 0n) {
    return side === 'buy'
      ? say('No buy orders left.', `The desk has no buy orders left for $${symbol}. You can still lock tokens you already have.`, '<a class="btn line small" href="/make?from=own">Use my own tokens</a>')
      : say('No sell orders left.', `The desk cannot buy more $${symbol} right now.`);
  }
  if (ordersUsed >= desk.perWallet) return say('You have used all your orders for today.', `One wallet can send ${desk.perWallet} orders a day. The count starts again at 00:00 UTC.`);
  return '';
}
