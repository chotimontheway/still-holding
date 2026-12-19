import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describe, linkUntil, metaOf, minimumUnits, neededUnits, statusAt } from './status.js';

const M = 10n ** 6n, HOUR = 3_600, DAY = 24 * HOUR;
const LOCKED = Date.parse('2026-12-17T08:00:00Z') / 1000, DEADLINE = LOCKED + 7 * DAY;
const CALLER = '0x7F3A1cB20e5D44aB6c0E9a1277F0d3E84b5A9C21';
// As getCall returns it. State 2 is Open.
const call = { caller: CALLER, lockedAt: LOCKED, deadline: DEADLINE, exitAt: 0, notice: 6 * HOUR, state: 2, level: 2, minUnits: 1_000_000n * M };
const meta = { handle: 'nam_calls', symbol: 'PLUM' };
const facts = (d) => d.facts.map((f) => [f.label, f.value, f.note]);

test('the clock decides at the same second as the contract', () => {
  assert.equal(statusAt(call, DEADLINE - 1), 'Holding');
  assert.equal(statusAt(call, DEADLINE), 'Kept');
  const exit = { ...call, exitAt: LOCKED + 2 * DAY };
  assert.equal(statusAt(exit, exit.exitAt - 1), 'ExitAnnounced');
  assert.equal(statusAt(exit, exit.exitAt), 'Broken');
  assert.equal(statusAt(exit, DEADLINE + DAY), 'Broken', 'an exit can never become kept');
});

test('stored states do not move with the clock', () => {
  for (const [state, name] of [[0, 'None'], [1, 'Checking'], [3, 'NotOpened'], [4, 'TakenBack']]) {
    assert.equal(statusAt({ ...call, state }, DEADLINE + 1), name);
  }
});

test('an answer from our server ages correctly on the page', () => {
  const fromServer = { ...call, state: undefined, status: 'Holding', exitAt: null };
  assert.equal(statusAt(fromServer, DEADLINE + 1), 'Kept');
  assert.equal(statusAt({ ...fromServer, status: 'ExitAnnounced', exitAt: LOCKED + DAY }, LOCKED + 2 * DAY), 'Broken');
  assert.equal(statusAt({ ...fromServer, status: 'NotOpened' }, DEADLINE + 1), 'NotOpened');
});

test('the minimum and the lock it needs', () => {
  const supply = 1_000_000_000n * M;
  assert.deepEqual([0, 1, 2, 3, 4].map((level) => minimumUnits(supply, level) / M), [100_000n, 500_000n, 1_000_000n, 5_000_000n, 10_000_000n]);
  assert.equal(minimumUnits(10_001n, 0), 2n, 'rounded up');
  assert.equal(neededUnits(1_000_000n * M), 1_250_000n * M);
  assert.equal(neededUnits(3n), 4n);
});

test('still holding', () => {
  const d = describe(call, meta, DEADLINE - (5 * DAY + 14 * HOUR));
  assert.equal(d.title, 'Still holding: @nam_calls on $PLUM');
  assert.equal(d.spoken, 'Still holding. @nam_calls has at least 0.1% of $PLUM supply locked for 5 days 14 hours more.');
  assert.deepEqual(facts(d), [
    ['Has at least', '0.1% of supply', '1,000,000 $PLUM. The exact amount is hidden.'],
    ['Locked for', '5d 14h more', 'Until Dec 24, 08:00 UTC'],
  ]);
  assert.equal(d.progress.toFixed(2), '0.20'); // 34 of 168 hours
});

test('exit announced keeps the minimum until the notice ends', () => {
  const exitAt = LOCKED + 2 * DAY;
  const d = describe({ ...call, exitAt }, meta, exitAt - (4 * HOUR + 12 * 60));
  assert.deepEqual(facts(d), [
    ['Can take it all out in', '4h 12m', 'Dec 19, 08:00 UTC'],
    ['Until then, has at least', '0.1% of supply', 'This call can no longer be kept'],
  ]);
  assert.equal(d.progress.toFixed(1), '0.3'); // 1h 48m of 6 hours
});

test('the value of the minimum is next to it when it is known', () => {
  assert.equal(facts(describe({ ...call, valueUsd: '4803961' }, meta, LOCKED))[0][2], '1,000,000 $PLUM, about 4.80 USDC when locked. The exact amount is hidden.');
  assert.equal(describe({ ...call, valueUsd: '480' }, meta, DEADLINE).minimum, '1,000,000 $PLUM, less than 0.01 USDC when locked');
});

test('call broken says that the lock is open, not that somebody left', () => {
  const d = describe({ ...call, exitAt: LOCKED + 5 * DAY }, meta, DEADLINE);
  assert.deepEqual(facts(d), [
    ['The lock opened', '2 days early', 'Dec 22, 08:00 UTC'],
    ['Locked now', 'No minimum', 'They can take everything out'],
  ]);
  assert.equal(d.progress, 5 / 7);
  assert.doesNotMatch(JSON.stringify(d), /at least|they left|not known/i, 'the tokens may still be there');
  assert.equal(describe({ ...call, exitAt: LOCKED + 5 * DAY + 60 }, meta, DEADLINE).facts[0].value, '1d 23h early');
});

test('kept', () => {
  const d = describe(call, meta, DEADLINE + 30 * DAY);
  assert.deepEqual(facts(d), [
    ['Held for all', '7 days', 'Dec 17 to Dec 24, 2026'],
    ['Never went below', '0.1% of supply', '1,000,000 $PLUM'],
  ]);
  assert.equal(d.progress, 1);
});

test('nothing unconfirmed looks like a held call', () => {
  for (const state of [1, 3, 4]) {
    const d = describe({ ...call, state }, meta, LOCKED + 60);
    assert.equal(d.field, 'checking');
    assert.doesNotMatch(JSON.stringify(d), /still holding|has at least/i);
  }
  assert.match(describe({ ...call, state: 1 }, meta, LOCKED + DAY).text, /can take the tokens back/);
});

test('a number without a call is never shown as one', () => {
  assert.throws(() => describe({ ...call, state: 0 }, meta, LOCKED), /no call/);
});

test('until when a link counts', () => {
  assert.equal(linkUntil(call), LOCKED + DAY);
  assert.equal(linkUntil({ ...call, deadline: LOCKED + DAY }), LOCKED + 12 * HOUR, 'half of a one day lock');
  assert.equal(linkUntil({ ...call, exitAt: LOCKED + 8 * HOUR }), LOCKED + 2 * HOUR - 1, 'before the exit was announced');
});

test('without a confirmed X account the whole wallet address is the name', () => {
  const fromServer = { ...call, x: null, token: { symbol: 'PLUM' } };
  assert.equal(describe(call, metaOf(fromServer), LOCKED).title, `Still holding: ${CALLER} on $PLUM`);
});
