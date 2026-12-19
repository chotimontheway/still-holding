// A list of calls that stays true while it is open. Used by Home and the caller profile.
import { words } from '../../shared/format.js';
import { describe, metaOf, statusAt } from '../../shared/status.js';
import { api } from './ui/api.js';
import { callRow, notice } from './ui/parts.js';

/**
 * @param {HTMLElement} ul
 * @param {{onProfile?: boolean, example?: boolean}} options example: the rows lead nowhere, there is no such call
 * @returns {{show: (calls: object[], nowSec: number) => void, tick: (nowSec: number) => void}}
 *   tick: the countdowns, and a new row at the second a status changes
 */
export function createRows(ul, { onProfile = false, example = false } = {}) {
  let rows = [];

  const draw = (row, nowSec) => {
    const box = document.createElement('ul');
    box.innerHTML = callRow(row.call, nowSec, { onProfile });
    const li = box.firstElementChild, focused = row.li?.contains(document.activeElement);
    if (example) li.firstElementChild.removeAttribute('href');
    row.li?.replaceWith(li);
    if (focused) li.firstElementChild.focus({ preventScroll: true });
    Object.assign(row, { li, status: statusAt(row.call, nowSec) });
  };

  return {
    /** A row whose call did not change stays as it is, so a reader who is on it does not lose the place. */
    show(calls, nowSec) {
      const before = new Map(rows.map((row) => [row.call.id, row]));
      rows = calls.map((call) => {
        const old = before.get(call.id), row = old ?? {};
        if (JSON.stringify(old?.call) === JSON.stringify(call)) return row;
        row.call = call;
        draw(row, nowSec);
        return row;
      });
      const lines = rows.map((row) => row.li), focused = document.activeElement;
      if (lines.length === ul.children.length && lines.every((li, i) => li === ul.children[i])) return;
      ul.replaceChildren(...lines);
      if (ul.contains(focused)) focused.focus({ preventScroll: true });
    },
    tick(nowSec) {
      for (const row of rows) {
        if (statusAt(row.call, nowSec) !== row.status) { draw(row, nowSec); continue; }
        const { progress, row: { time } } = describe(row.call, metaOf(row.call), nowSec);
        const el = row.li.querySelector('.row-time');
        if (el.firstChild.data !== time) el.firstChild.data = time;
        const bar = el.querySelector('.bar i');
        if (bar) bar.style.width = `${(progress * 100).toFixed(1)}%`;
      }
    },
  };
}

/**
 * How far the clock of this device is off, and how old the answer of our server is, both in seconds.
 * An old answer and a wrong clock look the same from here, so in doubt the server tells its own delay.
 */
export async function measure(asOf) {
  const gap = Math.floor(Date.now() / 1000) - asOf;
  if (Math.abs(gap) < 120) return { skew: 0, age: Math.max(0, gap) };
  const { blockTime, lagSeconds } = await api.health();
  return { skew: blockTime + lagSeconds - Math.floor(Date.now() / 1000), age: lagSeconds };
}

/** The line over a list whose data is old, or ''. */
export const oldNotice = (age) => (age < 300 ? '' : notice({
  kind: 'problem',
  text: `This page last reached the chain ${words(Math.floor(age / 60) * 60)} ago. The status may have changed.`,
  html: '<button type="button" class="btn small" data-again>Try again</button>',
}));
