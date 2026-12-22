import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeeper } from './keeper.js';

const SLOT = 300, START = 1_800_000_000; // a full slot

test('one sample in every slot, one more when the price moved, and a failed one again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START * 1000 });
  const sent = [], tried = [], feed = { spot: 100n, slots: [{ low: 0n, high: 0n, index: 0, at: 0 }, { low: 0n, high: 0n, index: 0, at: 0 }] };
  let now = START, isDown = false;
  const keeper = createKeeper({
    client: { multicall: async () => [feed.spot, feed.slots] },
    wallet: {
      async send({ functionName }, gwei) {
        tried.push(gwei);
        if (isDown) throw new Error('the node is down');
        sent.push({ functionName, gwei, slot: Math.floor(now / SLOT) });
        const index = Math.floor(now / SLOT), slot = feed.slots[index % 2];
        if (slot.index !== index) Object.assign(slot, { index, low: feed.spot, high: feed.spot });
        Object.assign(slot, { at: now, low: feed.spot < slot.low ? feed.spot : slot.low, high: feed.spot > slot.high ? feed.spot : slot.high });
      },
    },
  });
  const run = async (seconds) => {
    for (const end = now + seconds; now < end;) {
      await keeper.round().catch(() => {});
      now += 30;
      t.mock.timers.setTime(now * 1000);
    }
  };

  await run(20 * SLOT);
  assert.deepEqual(sent.map(({ slot }) => slot - START / SLOT), Array.from({ length: 20 }, (_, i) => i));
  assert.ok(sent.every(({ functionName, gwei }) => functionName === 'poke' && gwei === '0.05'));

  await run(SLOT - 30); // the planned one of this slot is done
  sent.length = 0;
  feed.spot = 102n;
  await keeper.round();
  assert.equal(sent.length, 0, 'exactly 2% is not a move');
  feed.spot = 97n;
  await keeper.round();
  feed.spot = 103n;
  await keeper.round();
  feed.spot = 97n;
  await keeper.round();
  assert.deepEqual(sent.map(({ gwei }) => gwei), ['0.1', '0.1'], 'a price that this slot has seen before is no news');

  isDown = true;
  tried.length = 0;
  await run(2 * SLOT);
  assert.equal(tried[0], '0.05');
  assert.ok(tried.length > 9 && tried.slice(1).every((gwei) => gwei === '0.1'), 'a refused sample is worth the usual price');
  isDown = false;
  sent.length = 0;
  await run(30);
  assert.deepEqual(sent.map(({ gwei }) => gwei), ['0.1'], 'at once, not only in the next slot');
  sent.length = 0;
  await run(3 * SLOT);
  assert.ok(sent.length >= 2 && sent.every(({ gwei }) => gwei === '0.05'), 'cheap again after a success');
});
