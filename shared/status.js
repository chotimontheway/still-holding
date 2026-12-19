// The rules of CallVault.sol in JavaScript, and the words for each status.
import { amount, ceilDiv, percent, short, utc, utcSpan, words, worth } from './format.js';

/** Same order as `CallVault.Status`, so STATUS[await statusOf(id)] is the name. */
export const STATUS = ['None', 'Checking', 'NotOpened', 'TakenBack', 'Holding', 'ExitAnnounced', 'Broken', 'Kept'];

/** `CallVault.State` in the same order. "Open" is the only state where the clock decides. */
const STATE = ['None', 'Checking', 'Open', 'NotOpened', 'TakenBack'];

/** The five promises a caller can pick, by level, in hundredths of a percent of the supply. */
export const LEVEL_BPS = [1, 5, 10, 50, 100];
export const CHECK_WINDOW = 86_400; // Zama's answer must be posted within this time

/** The public minimum, rounded up like `CallVault.minimumUnits`. */
export const minimumUnits = (supplyUnits, level) => ceilDiv(BigInt(supplyUnits) * BigInt(LEVEL_BPS[level]), 10_000n);

/** The smallest lock that passes: 80% of it must still reach the minimum. */
export const neededUnits = (minUnits) => ceilDiv(BigInt(minUnits) * 5n, 4n);

/**
 * The status at a moment, same rule as `CallVault.statusOf`.
 * `call` is a getCall result (has `state`) or a call from our server (has `status`, maybe some minutes old).
 */
export function statusAt(call, nowSec) {
  const stored = call.state === undefined ? call.status : STATE[call.state];
  if (['None', 'Checking', 'NotOpened', 'TakenBack'].includes(stored)) return stored;
  if (call.exitAt) return nowSec < call.exitAt ? 'ExitAnnounced' : 'Broken';
  return nowSec < call.deadline ? 'Holding' : 'Kept';
}

/**
 * The last second at which linking an X account still counts. Otherwise a caller could link only the calls that went well:
 * within 24 hours, in the first half of the lock, and before an exit is announced.
 */
export const linkUntil = ({ lockedAt, deadline, exitAt, notice }) => Math.min(
  lockedAt + Math.min(86_400, Math.floor((deadline - lockedAt) / 2)), exitAt ? exitAt - notice - 1 : Infinity);

/** What to call the caller and the token, from a call of our server. */
export const metaOf = (call) => ({ handle: call.x?.handle ?? null, symbol: call.token.symbol });

/** "2 days" or "1d 23h": short enough for a big figure. */
const figure = (seconds) => (/^\d+ \w+$/.test(words(seconds)) ? words(seconds) : short(seconds));

/** The same after "held for all": "24 hours" reads better there than "1 day". */
const whole = (seconds) => (seconds === 86_400 ? '24 hours' : figure(seconds));

/**
 * Everything a page, a list row or a picture says about a call at one moment. Plain text: escape it before HTML.
 * @param {object} call getCall result or a call from our server. With `valueUsd` it also says what the minimum was worth.
 * @param {{handle?: string|null, symbol: string}} meta
 * @param {number} nowSec
 * @returns {{status: string, field: string, pose: string, lines: string[], short: string,
 *   facts: {label: string, value: string, note: string}[], text: string, progress: number,
 *   minimum: string, title: string, summary: string, spoken: string, alt: string,
 *   row: {amount: string, note?: string, time: string}}}
 *   field: the data-status value. lines: the big word. text: one extra sentence, or ''. progress: 0 to 1.
 *   minimum: the promised tokens and their value.
 *   title: for the tab and the link preview. summary: the line under it. spoken: for screen readers.
 */
export function describe(call, meta, nowSec) {
  const status = statusAt(call, nowSec);
  const who = meta.handle ? `@${meta.handle}` : call.caller, token = `$${meta.symbol}`;
  const share = percent(LEVEL_BPS[call.level], 10_000);
  const value = call.valueUsd ? `${worth(call.valueUsd)} when locked` : '', tokens = `${amount(call.minUnits)} ${token}`;
  const minimum = value ? `${tokens}, ${value}` : tokens;
  const length = call.deadline - call.lockedAt, until = utc(call.deadline, nowSec);
  const sack = `a tied sack marked ${meta.symbol}`;
  const made = (d) => ({ status, text: '', minimum, ...d, title: `${d.short}: ${who} on ${token}` });

  switch (status) {
    case 'Holding': {
      const left = call.deadline - nowSec;
      return made({
        field: 'holding', pose: 'holding', lines: ['Still', 'holding'], short: 'Still holding',
        facts: [
          { label: 'Has at least', value: `${share} of supply`, note: `${minimum}. The exact amount is hidden.` },
          { label: 'Locked for', value: `${short(left)} more`, note: `Until ${until}` },
        ],
        progress: 1 - left / length,
        summary: `At least ${share} of supply, locked until ${until}. The exact amount is hidden.`,
        spoken: `Still holding. ${who} has at least ${share} of ${token} supply locked for ${words(left)} more.`,
        alt: `A closed hand holds ${sack}. Still holding.`,
        row: { amount: `At least ${share} of supply`, note: value, time: `${words(left)} left` },
      });
    }
    case 'ExitAnnounced': {
      const left = call.exitAt - nowSec;
      return made({
        field: 'exiting', pose: 'exiting', lines: ['Exit', 'announced'], short: 'Exit announced',
        facts: [
          { label: 'Can take it all out in', value: short(left), note: utc(call.exitAt, nowSec) },
          { label: 'Until then, has at least', value: `${share} of supply`, note: 'This call can no longer be kept' },
        ],
        progress: 1 - left / call.notice,
        summary: `They can take everything out from ${utc(call.exitAt, nowSec)}. This call can no longer be kept.`,
        spoken: `Exit announced. ${who} can withdraw everything in ${words(left)}.`,
        alt: `A hand lets go of ${sack}. Exit announced.`,
        row: { amount: `At least ${share} of supply`, note: value, time: `${short(left)} until they can leave` },
      });
    }
    case 'Broken': {
      const early = figure(call.deadline - call.exitAt);
      return made({
        field: 'broken', pose: 'broken', lines: ['Call', 'broken'], short: 'Call broken',
        facts: [
          { label: 'The lock opened', value: `${early} early`, note: utc(call.exitAt, nowSec) },
          { label: 'Locked now', value: 'No minimum', note: 'They can take everything out' },
        ],
        progress: (call.exitAt - call.lockedAt) / length,
        summary: `The lock opened ${early} early. Since then they can take everything out.`,
        spoken: `Call broken. ${who} opened the lock ${words(call.deadline - call.exitAt)} early and can take everything out.`,
        alt: 'An open, empty hand. Call broken.',
        row: { amount: 'No minimum any more', note: `It was ${share} of supply`, time: `Opened ${early} early` },
      });
    }
    case 'Kept':
      return made({
        field: 'kept', pose: 'kept', lines: ['Kept', 'to the end'], short: 'Kept',
        facts: [
          { label: 'Held for all', value: whole(length), note: utcSpan(call.lockedAt, call.deadline) },
          { label: 'Never went below', value: `${share} of supply`, note: minimum },
        ],
        progress: 1,
        summary: `Held for all ${whole(length)} and never went below ${share} of supply.`,
        spoken: `Kept. ${who} held for all ${whole(length)}.`,
        alt: `A thumb goes up from the hand that holds ${sack}. Kept to the end.`,
        row: { amount: `At least ${share} of supply`, note: value, time: `Held for ${words(length)}` },
      });
    case 'Checking': {
      const late = nowSec >= call.lockedAt + CHECK_WINDOW;
      return made({
        field: 'checking', pose: 'holding', lines: ['Checking', 'the promise'], short: 'Checking',
        text: late
          ? 'No answer from Zama has reached the contract for 24 hours. The caller can take the tokens back.'
          : 'Zama is checking one yes or no: is there enough locked? This usually takes less than a minute. You can close this page.',
        facts: [
          { label: 'Promised at least', value: `${share} of supply`, note: 'Not confirmed yet' },
          { label: 'Locked for', value: figure(length), note: `Until ${until}` },
        ],
        progress: 0,
        summary: `The promise of at least ${share} of supply is not confirmed yet.`,
        spoken: 'Checking the promise. Nothing is confirmed yet.',
        alt: `A closed hand holds ${sack}. The promise is not confirmed yet.`,
        row: { amount: 'Not confirmed yet', time: `Asked for ${words(length)}` },
      });
    }
    case 'NotOpened':
    case 'TakenBack': {
      const back = status === 'TakenBack';
      const text = back
        ? 'No answer from Zama reached the contract within 24 hours, so the caller took the tokens back.'
        : 'Too little was locked for this promise, so the tokens went back to the caller.';
      return made({
        field: 'checking', pose: 'broken', lines: ['Did not', 'open'], short: 'Did not open', text,
        facts: [
          { label: 'Promised at least', value: `${share} of supply`, note: back ? 'Never confirmed' : 'Not enough was locked' },
          { label: 'Asked for', value: figure(length), note: `From ${utc(call.lockedAt, nowSec)}` },
        ],
        progress: 0, summary: text, spoken: `This call did not open. ${text}`,
        alt: 'An open, empty hand. This call did not open.',
        row: { amount: `Promised at least ${share}`, time: 'Nothing was locked' },
      });
    }
    default: throw new Error('There is no call with this number.');
  }
}
