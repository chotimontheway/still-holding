// What an outsider can work out about a hidden amount, from public data only.
import { ceilDiv } from './format.js';

const big = (value) => (value === null || value === undefined ? null : BigInt(value));

/**
 * All amounts are confidential units: BigInt, or decimal strings as our server sends them.
 * @param {object} inputs about the moment of the lock, when nothing else is said
 * @param {bigint|string|null} inputs.min the promised minimum, null while the contract has not confirmed it
 * @param {boolean} [inputs.isRead] false: we have not read the whole history, so tokens may have come from anywhere
 * @param {{maxTokens: bigint|string}[]} inputs.orders desk buys before the lock, each with the most it could bring
 * @param {boolean} inputs.usdcFromElsewhere hidden USDC came in: a transfer from another wallet, or a desk sale
 * @param {bigint|string} inputs.publicUsdcWrapped USDC the caller converted in public
 * @param {bigint|string} [inputs.publicUsdcUnwrapped] and converted back
 * @param {bigint|string|null} inputs.lowestBuyPriceE12 lowest desk price among the orders
 * @param {boolean} inputs.tokensFromElsewhere hidden tokens came in from another wallet
 * @param {bigint|string} inputs.publicTokensWrapped tokens the caller converted in public
 * @param {bigint|string} [inputs.publicTokensUnwrapped] and converted back
 * @param {bigint|string} [inputs.lockedElsewhere] what is proven to be in the caller's other open calls
 * @param {bigint|string|null} [inputs.laterCeiling] a ceiling from what the caller did in public after the lock
 * @returns {{min: bigint|null, low: bigint|null, high: bigint|null, narrow: boolean, unknown: 'transfer'|'gap'|null}}
 *   min holds while the call runs. low and high are about the amount locked at the start. null means "not known".
 *   unknown: why there is no high. transfer: encrypted tokens came from another wallet. gap: our data is not complete.
 */
export function rangeOf(inputs) {
  const min = big(inputs.min), low = min === null ? null : ceilDiv(min * 5n, 4n); // 80% of it must still reach the minimum
  const ceiling = ceilingOf(inputs), later = big(inputs.laterCeiling);
  const high = ceiling !== null && later !== null && later < ceiling ? later : ceiling;

  if (inputs.isRead === false) return { min, low, high: null, narrow: false, unknown: 'gap' };
  if (high === null) return { min, low, high, narrow: false, unknown: 'transfer' };
  // A ceiling under what is proven means that some source was missed. Better no ceiling than a false one.
  if (low !== null && high < low) return { min, low, high: null, narrow: false, unknown: 'gap' };
  return { min, low, high, narrow: min !== null && min * 5n >= high * 3n, unknown: null };
}

/** The most that a wallet could have at one moment: everything that came in, less what publicly left or is locked. */
export function ceilingOf({
  orders, usdcFromElsewhere, publicUsdcWrapped, publicUsdcUnwrapped = 0n, lowestBuyPriceE12,
  tokensFromElsewhere, publicTokensWrapped, publicTokensUnwrapped = 0n, lockedElsewhere = 0n,
}) {
  if (tokensFromElsewhere) return null;
  const mostByOrders = orders.reduce((sum, order) => sum + BigInt(order.maxTokens), 0n);
  const lowestPrice = big(lowestBuyPriceE12);
  const mostByMoney = usdcFromElsewhere || lowestPrice === null
    ? null
    : ceilDiv((BigInt(publicUsdcWrapped) - BigInt(publicUsdcUnwrapped)) * 10n ** 12n, lowestPrice);
  const bought = mostByMoney === null || mostByOrders < mostByMoney ? mostByOrders : mostByMoney;
  return bought + BigInt(publicTokensWrapped) - BigInt(publicTokensUnwrapped) - BigInt(lockedElsewhere);
}
