// Made up calls for an empty list, so that a first visitor sees what a list looks like. Always shown as "Example data".

const HOUR = 3_600, DAY = 24 * HOUR;

/** @param {number} nowSec @returns {object[]} in the shape of our server, one of each status */
export function exampleCalls(nowSec) {
  const call = (id, handle, symbol, level, ago, length, exitIn = null) => ({
    id, caller: '', token: { symbol, supplyUnits: String(10n ** 15n) }, level, minUnits: '0', byCreator: false,
    status: 'Holding', lockedAt: nowSec - ago, deadline: nowSec - ago + length, notice: 6 * HOUR,
    exitAt: exitIn && nowSec + exitIn, x: { handle, late: false },
  });
  return [
    call(1, 'tido_x', 'MOTH', 1, 3 * DAY, 14 * DAY, 4 * HOUR + 12 * 60),
    call(2, 'nam_calls', 'PLUM', 2, DAY + 10 * HOUR, 7 * DAY),
    call(3, 'nam_calls', 'ROOK', 3, 31 * DAY, 30 * DAY),
    call(4, 'quickflip', 'PLUM', 2, 6 * DAY, 7 * DAY, -DAY),
  ];
}
