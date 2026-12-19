// Everything on a call page under the header. The server writes it into the HTML, the browser redraws it when the
// status changes, so both always say the same.
import { addressUrl, ADDR, isOurs, txUrl } from '../../shared/addresses.js';
import { amount, esc, noticeWords, percent, utc, words, worth as usdWorth } from '../../shared/format.js';
import { rangeOf } from '../../shared/range.js';
import { LEVEL_BPS, describe, metaOf, neededUnits, statusAt } from '../../shared/status.js';
import { POSES, hand } from './ui/hand.js';
import { address, addressText, bar, face, notice, time } from './ui/parts.js';
import { rangeBar, rangeKey } from './ui/rangebar.js';

/**
 * @typedef {object} Page
 * @property {'ok'|'unknown'|'missing'} state unknown: the chain did not answer. missing: there is no such call
 * @property {object|null} call in the shape of our server
 * @property {number|null} checkedAt time of the block that was read, or of the last answer our server had
 * @property {number} [block]
 * @property {number} [now] the clock of the server that made the page
 * @property {boolean} [contractWallet]
 * @property {object[]|null} [timeline] this and all below come from our server: null when it did not answer
 * @property {object|null} [range]
 * @property {string|null} [valueUsd] what the minimum was worth at the start, in USDC units
 * @property {number|null} [tokenCreatedAt]
 * @property {string} site the address of this website
 */

const nameOf = (call) => (call.x ? `@${call.x.handle}` : call.caller);
const profileOf = (call) => `/u/${call.x ? call.x.handle : call.caller}`;

/** What the page says at one moment. `field` is the data-status value, `title` and `summary` are for the tab and links. */
export function say(page, nowSec) {
  if (page.state === 'missing') {
    return {
      field: 'checking', pose: 'broken', label: '', lines: ['We cannot', 'find', 'this call'], facts: [],
      text: 'Check the link, or look up the caller.',
      title: 'We cannot find this call', summary: 'There is no call with this number.', alt: 'An open, empty hand.',
    };
  }
  const { call } = page;
  if (page.state === 'unknown') {
    const last = call && describe(call, metaOf(call), page.checkedAt).short;
    return {
      field: 'checking', pose: 'holding', label: '?', lines: ['We cannot', 'check', 'right now'], facts: [],
      text: last ? `Last known: ${last}, ${utc(page.checkedAt, nowSec)}.` : 'The chain did not answer, so we do not know the status of this call.',
      title: 'We cannot check right now', summary: 'The status of this call could not be read from the chain.',
      alt: 'A sack with a question mark. The status is not known.',
    };
  }
  return { ...describe(call, metaOf(call), nowSec), label: call.token.symbol };
}

/** The first screen, inside the coloured field. */
export function stage(page, nowSec) {
  const d = say(page, nowSec);
  return `<div class="say">
${page.call ? who(page) : ''}
<h1 class="status">${d.lines.join('<br>')}</h1>
${d.text && `<p class="say-more lead">${esc(d.text)}</p>`}
${d.field === 'checking' ? '' : `<div class="clock">${bar(d.progress)}</div>`}
${d.facts.length ? `<dl class="facts num">${d.facts.map((fact) => `<div><dt>${esc(fact.label)}</dt><dd>${esc(fact.value)}</dd><dd class="small">${withTimes(fact.note, page.call, nowSec)}</dd></div>`).join('')}</dl>` : ''}
<div class="actions">${buttons(page, d, 'btn on')}</div>
</div>
<div class="grip" data-pose="${d.pose}">${hand(POSES[d.pose], { label: d.label, title: d.alt })}</div>`;
}

/** Dates inside a sentence become <time>, so that they can show the visitor's own time. */
function withTimes(text, { deadline, exitAt }, nowSec) {
  let html = esc(text);
  for (const at of [deadline, exitAt]) if (at) html = html.replace(utc(at, nowSec), time(at, utc(at, nowSec)));
  return html;
}

function who({ call, contractWallet, timeline }) {
  const isOpened = !['Checking', 'NotOpened', 'TakenBack'].includes(statusAt(call, 0));
  const notes = [
    isOurs(call.caller) && 'Our own test call',
    !call.x && timeline && 'X account not confirmed',
    call.x?.late && 'X account linked late',
    call.x?.deleted && 'X post deleted',
    call.byCreator && 'Token creator',
    contractWallet && 'Smart contract wallet, it can change owner',
  ].filter(Boolean);
  return `<div class="who">${face(call.x?.handle, call.caller)}
<p><a href="${esc(profileOf(call))}">${call.x ? esc(nameOf(call)) : addressText(call.caller)}</a> ${isOpened ? 'locked' : 'promised to lock'} <a href="${addressUrl(call.token.address)}" target="_blank" rel="noopener">$${esc(call.token.symbol)}</a>
${notes.length ? `<small>${notes.join('. ')}</small>` : ''}</p></div>`;
}

/** One main button and Share. Shown in the field, and under it on phones. */
function buttons(page, d, main) {
  if (page.state === 'missing') return `<a class="${main}" href="/#find">Find a caller</a><a class="btn line" href="/#calls">See all calls</a>`;
  if (page.state === 'unknown') return `<a class="${main}" href="">Try again</a>`;
  const { call } = page;
  const over = ['Broken', 'Kept', 'NotOpened', 'TakenBack'].includes(d.status);
  return `${over
    ? `<a class="${main}" href="${esc(profileOf(call))}">See all calls by ${call.x ? esc(nameOf(call)) : 'this wallet'}</a>`
    : `<button type="button" class="${main}" data-follow>Follow this call</button>`}
<a class="btn line" data-share href="${esc(postOnX(page, nowOf(page)))}" target="_blank" rel="noopener">Share</a>`;
}

const nowOf = (page) => page.now ?? page.checkedAt;

/** The address to share. The status is part of it, so that X makes a new preview after a change. */
export const shareUrl = (page, nowSec) => `${page.site}/c/${page.call.id}?s=${say(page, nowSec).field}`;
export const postOnX = (page, nowSec) =>
  `https://x.com/intent/post?${new URLSearchParams({ text: say(page, nowSec).title, url: shareUrl(page, nowSec) })}`;

/** The picture's file name: a new one after each change of status and each hour, because X keeps pictures. */
export const shareName = (field, nowSec) => `${field}-${new Date(nowSec * 1000).toISOString().slice(0, 13).replaceAll('-', '')}`;

/** Everything under the field. */
export function details(page, nowSec) {
  const d = say(page, nowSec);
  const follow = `<div class="follow wrap">${buttons(page, d, 'btn')}</div>`;
  if (page.state !== 'ok') return follow;
  return `${follow}
<div id="your-call" class="wrap"></div>
${page.timeline ? '' : `<div class="wrap sec-note">${notice({ text: 'Our server is not answering, so withdrawals, X posts and the upper limit are missing below. The status above comes straight from the chain.' })}</div>`}
${workedOut(page, d, nowSec)}
<section class="sec"><div class="wrap two">
<div class="parts">
<div><h2>What happened so far</h2>
<ol class="log num">${story(page, nowSec).map((event) => entry(event, page.call, nowSec)).join('')}</ol></div>
<div><h2>What this page cannot see</h2>
<p class="read"><b>Other wallets.</b> This caller may hold, buy or sell $${esc(page.call.token.symbol)} somewhere else and we would not know. The promise covers only the tokens locked here.</p></div>
</div>
<div><h2>Check it yourself</h2>${proof(page, nowSec)}</div></div></section>`;
}

const HOW = '<a href="/#how">How this works</a>';

/** The panel with the range bar, or one sentence where there is no range to show. */
function workedOut(page, d, nowSec) {
  const { call, range: inputs } = page, { symbol, supplyUnits } = call.token;
  const token = `$${esc(symbol)}`, over = ['Broken', 'Kept'].includes(d.status);
  const open = over || ['Holding', 'ExitAnnounced'].includes(d.status);
  const section = (text, left = '', right = '') => `<section class="sec"><div class="wrap two worked-out">
<div><h2>What is proven and what is hidden</h2><p class="read">${text}</p>${left}</div>${right && `<div>${right}</div>`}</div></section>`;
  const share = percent(LEVEL_BPS[call.level], 10_000), needed = `${amount(neededUnits(call.minUnits))} ${token}`;

  if (d.status === 'Checking') {
    return section(`Nothing is proven yet. The caller sent an encrypted amount of ${token} to a contract, and Zama checks whether it is enough for the promise. After a yes, this page shows at least ${share} of supply, and never the exact amount. ${HOW}`);
  }
  if (d.status === 'TakenBack') {
    return section(`The contract never confirmed the promise. Anyone can still ask Zama for the one yes or no: whether at least ${needed} was sent. The exact amount was never shown. ${HOW}`);
  }
  if (d.status === 'NotOpened') return section(`The answer was no, so less than ${needed} was sent. The exact amount was never shown. ${HOW}`);
  if (!open) return '';

  const text = {
    Holding: `The caller locked ${token} in a contract. It proves that at least ${share} of supply is in there, and it keeps the exact amount encrypted. ${HOW}`,
    ExitAnnounced: `The caller locked ${token} in a contract. It proves that at least ${share} of supply stays in there until the notice ends, and it keeps the exact amount encrypted. ${HOW}`,
    Broken: `While the lock ran, the contract proved that at least ${share} of supply was in there, and kept the exact amount encrypted. ${stillThere(page) || 'What they hold now is not known.'} ${HOW}`,
    Kept: `Until the deadline the contract proved that at least ${share} of supply was in there, and kept the exact amount encrypted. What they hold now is not known. ${HOW}`,
  }[d.status];
  if (!inputs) return section(text);

  const range = rangeOf({ ...inputs, min: call.minUnits });
  const limits = over
    ? 'From public data anyone could narrow the amount down to this range.'
    : 'From public data anyone can narrow the amount down to this range. Only the caller, and the one wallet the caller may pick, can read the real number.';
  return section(text, `<p class="muted read">${limits}</p>${rangeBar(range, supplyUnits)}${worth(page)}${converted(page, range.high)}`, rangeKey(range, symbol, over));
}

/** After an exit everything may leave. As long as nothing did, the minimum is still there. Our server reads the withdrawals. */
function stillThere({ call, timeline }) {
  if (!timeline || timeline.some(({ kind, at }) => kind === 'withdrawal' && at >= call.exitAt)) return '';
  return `The caller has not taken anything out since the lock opened, so at least ${percent(LEVEL_BPS[call.level], 10_000)} is still in there.`;
}

/** At most a fifth can leave early, so a public conversion after a withdrawal hints at the whole. */
function converted({ call, range }, high) {
  const units = BigInt(range.convertedAfterWithdrawal ?? 0);
  if (units * 5n <= neededUnits(call.minUnits)) return ''; // the promise already proves more
  if (high !== null && units * 5n > high) return ''; // some of it came from somewhere else
  const token = `$${esc(call.token.symbol)}`;
  return `<p class="read">After a withdrawal, this wallet turned <b>${amount(units)} ${token}</b> back into normal tokens, in public. If they came from this lock, it started with at least ${amount(units * 5n)} ${token}.</p>`;
}

/** A small promise in a cheap, new token costs almost nothing, so the page says what it was worth. */
function worth({ call, valueUsd, tokenCreatedAt }) {
  if (!valueUsd) return '';
  const token = `$${esc(call.token.symbol)}`;
  return `<p class="read">The promised ${amount(call.minUnits)} ${token} was worth <b>${usdWorth(valueUsd)}</b>, at the lowest price around the moment of the lock.${tokenCreatedAt ? ` The token was <b>${words(call.lockedAt - tokenCreatedAt)} old</b> then.` : ''}</p>`;
}

/** The events our server found, completed with what the call itself and the clock already tell. */
function story({ call, timeline }, nowSec) {
  const status = statusAt(call, nowSec);
  const own = [
    { kind: 'locked', at: call.lockedAt },
    call.answeredAt && { kind: status === 'NotOpened' ? 'notOpened' : 'opened', at: call.answeredAt },
    call.exitAt && { kind: 'exit', at: call.exitAt - call.notice },
    status === 'Broken' && { kind: 'broken', at: call.exitAt },
    status === 'Kept' && { kind: 'kept', at: call.deadline },
  ].filter(Boolean);
  const found = timeline ?? [], kinds = new Set(found.map((event) => event.kind));
  return [...found, ...own.filter((event) => !kinds.has(event.kind))].sort((a, b) => a.at - b.at);
}

const fromLock = (at, lockedAt) => `${words(Math.abs(at - lockedAt))} ${at < lockedAt ? 'before' : 'after'} locking`;

/** What each link of the story is about, for screen readers: several of them say "Transaction". */
const LINK_NAMES = {
  locked: 'locked', opened: 'confirmed', notOpened: 'did not open', takenBack: 'taken back', withdrawal: 'withdrawal', exit: 'exit announced',
  viewer: 'one wallet may read the amount', xPost: 'the call on X', firstPost: 'the first post on X',
};

/** One line of the story. */
function entry({ kind, at, tx, data }, call, nowSec) {
  const token = `$${esc(call.token.symbol)}`, share = percent(LEVEL_BPS[call.level], 10_000);
  const length = words(call.deadline - call.lockedAt), end = call.exitAt || call.deadline;
  const before = at < call.lockedAt;
  const when = `<b${before ? ' class="error"' : ''}>${fromLock(at, call.lockedAt)}</b>`;
  const text = {
    locked: () => `Locked ${token} for ${length}. Amount hidden.`,
    opened: () => `The contract confirmed at least ${share} of supply, ${fromLock(at, call.lockedAt)}.`,
    notOpened: () => 'The answer was no. The tokens went back to the caller.',
    takenBack: () => 'Took the tokens back, because no answer had come within 24 hours.',
    withdrawal: () => (at < end ? 'Asked to take some out. At most 20% can leave. Amount hidden.' : 'Withdrawal after the lock. Amount hidden.'),
    exit: () => `Announced the exit, with ${noticeWords(call.notice)} of notice.`,
    viewer: () => `Let one wallet read the amount: <span class="any">${addressText(data?.viewer ?? call.viewer)}</span>`,
    xPost: () => `Posted the call on X, ${when}.${call.x?.late ? ' Linked late, so it does not count on the profile.' : ''}${call.x?.deleted ? ' The post was deleted.' : ''}`,
    firstPost: () => `First post about ${token} on X, ${when}.`,
    broken: () => `The notice ended ${words(call.deadline - call.exitAt)} before the deadline. The call is broken for good.`,
    kept: () => 'The lock ended with no exit. The call is kept.',
  }[kind]();
  const post = { xPost: call.x?.postUrl, firstPost: call.firstPost?.postUrl }[kind];
  const href = tx ? txUrl(tx) : post;
  const link = href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${tx ? 'Transaction' : 'Post'}<span class="sr">: ${LINK_NAMES[kind]}</span></a>` : '';
  return `<li>${time(at, utc(at, nowSec))}<span>${text}</span>${link}</li>`;
}

export const lastRead = ({ checkedAt, block }, nowSec) => `Last read ${time(checkedAt, utc(checkedAt, nowSec))}, block ${block.toLocaleString('en-US')}.`;

function proof(page, nowSec) {
  const { call } = page;
  return `<p>The status comes from the vault contract, not from us. Its function statusOf(${call.id}) gives everyone the same answer. <span id="read">${lastRead(page, nowSec)}</span></p>
<div class="proof">${address('Caller', call.caller)}${address('Vault contract', ADDR.vault)}${address(`$${call.token.symbol}`, call.token.address)}</div>
<p class="mine"><button type="button" class="link" data-mine>This is my call</button></p>`;
}
