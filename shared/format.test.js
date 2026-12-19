import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amount, esc, parseAmount, percent, price, short, utc, utcDay, utcSpan, words } from './format.js';

const M = 10n ** 6n, SUPPLY = 1_000_000_000n * M;
const at = (iso) => Date.parse(iso) / 1000;

test('amounts show every digit that counts', () => {
  assert.equal(amount(1_000_000n * M), '1,000,000');
  assert.equal(amount('1000000500000'), '1,000,000.5');
  assert.equal(amount(1n), '0.000001');
  assert.equal(amount(0n), '0');
  assert.equal(amount(1_999_999n, { digits: 2 }), '1.99');
  assert.equal(amount(1_990_001n, { digits: 2, up: true }), '2');
  assert.equal(amount(999_999_000_001n, { digits: 0, up: true }), '1,000,000');
});

test('typed amounts are read exactly or refused', () => {
  assert.equal(parseAmount('3,000,000'), 3_000_000n * M);
  assert.equal(parseAmount(' 1000.5 '), 1_000_500_000n);
  assert.equal(parseAmount('.000001'), 1n);
  assert.equal(parseAmount('9007199254740993'), 9_007_199_254_740_993n * M);
  for (const text of ['', '.', '1,5', '1.0000001', '-1', '1e6', '10,00', 'ten']) assert.equal(parseAmount(text), null, text);
});

test('percent of supply rounds away from a false claim', () => {
  assert.equal(percent(1_000_000n * M, SUPPLY), '0.1%');
  assert.equal(percent(1n, 10_000n), '0.01%');
  assert.equal(percent(SUPPLY, SUPPLY), '100%');
  assert.equal(percent(3_333_333n * M, SUPPLY), '0.33%');
  assert.equal(percent(3_333_333n * M, SUPPLY, { up: true }), '0.34%');
  assert.equal(percent(50_000n * M, SUPPLY), '0.005%');
});

test('prices keep four digits that count', () => {
  assert.equal(price(101_000_000n), '0.000101');
  assert.equal(price(4_011_223n), '0.000004011');
  assert.equal(price(1_234_567_000_000n), '1.234');
  assert.equal(price(12_345_678_000_000_000n), '12,345.67');
  assert.equal(price('2000000000000'), '2');
});

test('durations', () => {
  assert.equal(words(5 * 86_400 + 14 * 3_600 + 59), '5 days 14 hours');
  assert.equal(words(7 * 86_400), '7 days');
  assert.equal(words(86_400), '1 day');
  assert.equal(words(4 * 3_600 + 12 * 60), '4 hours 12 minutes');
  assert.equal(words(31 * 60 + 20), '31 minutes');
  assert.equal(words(5), '5 seconds');
  assert.equal(words(-3), '0 seconds');
  assert.equal(short(5 * 86_400 + 14 * 3_600), '5d 14h');
  assert.equal(short(4 * 3_600 + 12 * 60), '4h 12m');
  assert.equal(short(725), '12m 05s');
  assert.equal(short(-1), '0m 00s');
});

test('dates are UTC and show the year when it is not this one', () => {
  const now = at('2026-12-18T18:00:00Z');
  assert.equal(utc(at('2026-12-24T08:00:00Z'), now), 'Dec 24, 08:00 UTC');
  assert.equal(utc(at('2027-01-03T00:05:00Z'), now), 'Jan 3, 2027, 00:05 UTC');
  assert.equal(utcDay(now), 'Dec 18, 2026');
  assert.equal(utcSpan(at('2026-12-17T08:00:00Z'), at('2026-12-24T08:00:00Z')), 'Dec 17 to Dec 24, 2026');
  assert.equal(utcSpan(at('2026-12-28T08:00:00Z'), at('2027-01-04T08:00:00Z')), 'Dec 28, 2026 to Jan 4, 2027');
});

test('esc leaves no way out of markup or an attribute', () => {
  assert.equal(esc(`<b a="x">&'`), '&#60;b a=&#34;x&#34;&#62;&#38;&#39;');
});
