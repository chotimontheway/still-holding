// The bar "What outsiders can work out". Takes the answer of rangeOf in shared/range.js.
import { amount, esc, percent } from '../../../shared/format.js';

const css = (share) => `${(share * 100).toFixed(2)}%`;

/** Where the parts end, and their words. The scale is linear and starts at 0. */
function parts({ min, high }, supplyUnits) {
  const supply = BigInt(supplyUnits);
  const top = high !== null && high > supply ? supply : high;
  // With a ceiling the last 2/7 is ruled out. Without one the hidden part runs to the end of the bar.
  const scale = top === null ? min * 7n : (top * 14n) / 10n;
  const minAt = Number((min * 10_000n) / scale) / 10_000, maxAt = top === null ? 1 : Number((top * 10_000n) / scale) / 10_000;
  return {
    minAt, maxAt, close: maxAt - minAt < 0.3, // then the first label goes to the left of its tick
    least: percent(min, supply), most: top === null ? 'Not known' : percent(top, supply, { up: true }),
  };
}

const spoken = ({ least, most }) => `At least ${least} of supply. At most: ${most === 'Not known' ? 'not known' : most}.`;
const tick = (at, value, words, before) => `<span${before ? ' class="before"' : ''} style="--at:${css(at)}"><b>${value}</b>${words}</span>`;
const ticks = (p) => tick(p.minAt, p.least, 'at least', p.close) + tick(p.maxAt, p.most, 'at most', p.maxAt === 1);

/** HTML of the bar. Only for a range with a known `min`. */
export function rangeBar(range, supplyUnits) {
  const p = parts(range, supplyUnits);
  return `<div class="range" style="--min:${css(p.minAt)};--max:${css(p.maxAt)}">
<div class="rail" role="img" aria-label="${spoken(p)}"><span class="sure"></span><span class="maybe"></span><span class="never"></span></div>
<div class="ticks num" aria-hidden="true">${ticks(p)}</div></div>`;
}

/** Moves a bar that is already on the page, for the live preview in Make a call. `el` is the .range element. */
export function moveRange(el, range, supplyUnits) {
  const p = parts(range, supplyUnits);
  el.style.setProperty('--min', css(p.minAt));
  el.style.setProperty('--max', css(p.maxAt));
  el.querySelector('.rail').setAttribute('aria-label', spoken(p));
  el.querySelector('.ticks').innerHTML = ticks(p);
}

/** The three explanations next to the bar. `over`: the lock has ended. */
export function rangeKey({ low, high, unknown }, symbol, over) {
  const token = `$${esc(symbol)}`;
  const ruledOut = high === null
    ? `<b>No upper limit is known.</b> ${unknown === 'transfer'
      ? 'Encrypted tokens came in from another wallet, so nothing is ruled out.'
      : 'We could not read the whole history of this wallet, so nothing is ruled out.'}`
    : `<b>Ruled out.</b> From its public deposits and orders, the most this wallet could have locked is ${amount(high, { digits: 0, up: true })} ${token}.`;
  return `<ul class="key">
<li><i class="sure"></i><span><b>Proven.</b> The contract checked this part once and ${over ? 'blocked any withdrawal below it while the lock ran' : 'blocks any withdrawal that would go below it'}. Locked at the start: at least 1.25 times that, ${amount(low)} ${token}.</span></li>
<li><i class="maybe"></i><span><b>Hidden.</b> The real number is somewhere in here, encrypted.</span></li>
<li><i class="never"></i><span>${ruledOut}</span></li>
</ul>`;
}
