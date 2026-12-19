// Worked by hand. 1,000,000,000 PLUM supply, one desk order brings at most 5,000,000, a price of 0.0001 USDC is 1e8 (E12).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rangeOf } from './range.js';

const M = 10n ** 6n, CAP = { maxTokens: 5_000_000n * M };
const base = {
  min: 1_000_000n * M, orders: [CAP], usdcFromElsewhere: false, publicUsdcWrapped: 1_000n * M,
  lowestBuyPriceE12: 100_000_000n, tokensFromElsewhere: false, publicTokensWrapped: 0n,
};
const millions = ({ min, low, high, narrow, unknown }) => ({ min: show(min), low: show(low), high: show(high), narrow, ...(unknown && { unknown }) });
const show = (units) => (units === null ? null : Number(units) / 1e12);
const range = (change) => millions(rangeOf({ ...base, ...change }));

test('one order: at most what the desk sells in one order', () => {
  // 1,000 USDC would buy 10,000,000, the order limit is lower. 1.25 times the minimum was needed to open.
  assert.deepEqual(range({}), { min: 1, low: 1.25, high: 5, narrow: false });
});

test('a small public USDC deposit is a lower ceiling than the orders', () => {
  // 303 USDC / 0.000101 = 3,000,000.
  assert.equal(range({ publicUsdcWrapped: 303n * M, lowestBuyPriceE12: 101_000_000n }).high, 3);
  assert.equal(range({ publicUsdcWrapped: 303n * M, lowestBuyPriceE12: 101_000_000n, orders: [CAP, CAP] }).high, 3);
});

test('the ceiling by money is rounded up, never down', () => {
  // 1 USDC / 0.000003 = 333,333.333333 and a bit more.
  const { high } = rangeOf({ ...base, min: 1n, publicUsdcWrapped: M, lowestBuyPriceE12: 3_000_000n });
  assert.equal(high, 333_333_333_334n);
});

test('hidden USDC removes the money ceiling, the order ceiling stays', () => {
  assert.equal(range({ usdcFromElsewhere: true, publicUsdcWrapped: 303n * M, orders: [CAP, CAP] }).high, 10);
});

test('publicly converted tokens are added', () => {
  assert.equal(range({ publicTokensWrapped: 2_000_000n * M }).high, 7);
  assert.equal(range({ orders: [], lowestBuyPriceE12: null, publicTokensWrapped: 8_000_000n * M }).high, 8);
});

test('hidden tokens from another wallet: no ceiling is known', () => {
  assert.deepEqual(range({ tokensFromElsewhere: true }), { min: 1, low: 1.25, high: null, narrow: false, unknown: 'transfer' });
});

test('nothing is claimed before the contract confirmed the minimum', () => {
  assert.deepEqual(range({ min: null }), { min: null, low: null, high: 5, narrow: false });
});

test('a ceiling under the proven part is a gap in our data, so it is not shown', () => {
  assert.deepEqual(range({ orders: [], lowestBuyPriceE12: null }), { min: 1, low: 1.25, high: null, narrow: false, unknown: 'gap' });
  assert.deepEqual(range({ isRead: false, tokensFromElsewhere: true }), { min: 1, low: 1.25, high: null, narrow: false, unknown: 'gap' });
});

test('what was converted back in public, and what is locked in other calls, cannot be in this call', () => {
  const own = { orders: [], lowestBuyPriceE12: null, publicTokensWrapped: 8_000_000n * M };
  assert.deepEqual(range({ ...own, publicTokensUnwrapped: 6_000_000n * M }), { min: 1, low: 1.25, high: 2, narrow: false });
  assert.equal(range({ ...own, lockedElsewhere: 2_500_000n * M }).high, 5.5);
  // 1,000 USDC in, 700 back: 300 USDC buy at most 3,000,000.
  assert.equal(range({ publicUsdcUnwrapped: 700n * M }).high, 3);
});

test('a lower ceiling from after the lock counts, a higher one does not', () => {
  assert.equal(range({ laterCeiling: 1_500_000n * M }).high, 1.5);
  assert.equal(range({ laterCeiling: 9_000_000n * M }).high, 5);
  assert.equal(range({ laterCeiling: 9_000_000n * M, tokensFromElsewhere: true }).high, null);
});

test('narrow from 60% of the ceiling', () => {
  assert.equal(range({ min: 3_000_000n * M }).narrow, true);
  assert.equal(range({ min: 3_000_000n * M - 1n }).narrow, false);
});

test('decimal strings from the server give the same answer', () => {
  const json = JSON.parse(JSON.stringify(base, (_, value) => (typeof value === 'bigint' ? value.toString() : value)));
  assert.deepEqual(rangeOf(json), rangeOf(base));
});
