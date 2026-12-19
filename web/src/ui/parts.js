// Small pieces of HTML used on several pages. They return text, so the server can use them too.
// Everything passed in is plain text and is escaped here, except where a parameter is called `html`.
import { addressUrl, isOurs, sourceUrl, txUrl } from '../../../shared/addresses.js';
import { esc, utc, utcDay, words } from '../../../shared/format.js';
import { describe, metaOf } from '../../../shared/status.js';
import { POSES, hand } from './hand.js';

/** A share of time as a bar. `label` is for screen readers, leave it out when the text next to it says the same. */
export const bar = (progress) => `<span class="bar" aria-hidden="true"><i style="width:${(Math.min(1, Math.max(0, progress)) * 100).toFixed(1)}%"></i></span>`;

/** A moment as a <time>. Its tooltip gets the local time from `localTimes` in dom.js. */
export const time = (seconds, text = utc(seconds)) => `<time datetime="${new Date(seconds * 1000).toISOString()}">${esc(text)}</time>`;

/** A full address. Where it needs two lines, it breaks in the middle and not two letters before its end. */
export const addressText = (wallet) => `${esc(wallet.slice(0, 21))}<wbr>${esc(wallet.slice(21))}`;

/** A pattern made from an address, so that the same wallet is recognised at a glance. 5 by 5, mirrored. */
function walletMark(wallet) {
  const digits = [...wallet.slice(2)].map((digit) => parseInt(digit, 16));
  const square = (x, y) => `M${x} ${y}h1v1h-1z`;
  const squares = Array.from({ length: 15 }, (_, i) => {
    const x = i % 3, y = Math.floor(i / 3);
    if (!((digits[i] ^ digits[i + 15]) & 1)) return '';
    return square(x, y) + (x < 2 ? square(4 - x, y) : '');
  });
  return `<svg viewBox="0 0 5 5" shape-rendering="crispEdges"><path d="${squares.join('')}" fill="currentColor"/></svg>`;
}

/** The small picture beside a name: a round letter for a confirmed X account, a square pattern for a wallet. */
export const face = (handle, wallet) => (handle
  ? `<span class="face" aria-hidden="true">${esc(handle[0].toUpperCase())}</span>`
  : `<span class="face pattern" aria-hidden="true">${walletMark(wallet)}</span>`);

/** One call of our server as a list row. On a profile the caller is known, so the row says when the lock began instead. */
export function callRow(call, nowSec, { onProfile = false } = {}) {
  const d = describe(call, metaOf(call), nowSec), { x } = call;
  const locked = d.field !== 'checking'; // before the yes, and after a no, nothing is locked for sure
  const who = `${face(x?.handle, call.caller)}<span>${x ? `@${esc(x.handle)}` : addressText(call.caller)}${[isOurs(call.caller) && 'Our own test call', call.byCreator && 'Token creator'].filter(Boolean).map((note) => `<br>${note}`).join('')}</span>`;
  const when = `<span>${[
    `${locked ? 'Locked' : 'Asked'} for ${words(call.deadline - call.lockedAt)} on ${utcDay(call.lockedAt)}`,
    x?.late && 'Linked late', x?.deleted && 'X post deleted',
  ].filter(Boolean).join('. ')}</span>`;
  return `<li><a class="row" href="/c/${call.id}" data-status="${d.field}">
<span class="mini" data-pose="${d.pose}">${hand(POSES[d.pose])}</span>
<span class="row-what"><b>$${esc(call.token.symbol)}</b> <span>${d.short}</span></span>
<span class="row-amount num"><b>${d.row.amount}</b> <small>${d.row.note ?? ''}</small></span>
<span class="row-time num">${d.row.time}${locked ? bar(d.progress) : ''}</span>
<span class="row-who num">${onProfile ? when : who}</span></a></li>`;
}

/** Outlines in place of rows while a list loads. Goes into the same <ul class="rows">. */
export const emptyRows = (count = 3) => Array.from({ length: count }, () =>
  '<li class="row waiting" aria-hidden="true"><span class="mini"></span><span class="row-what"><i></i><i></i></span><span class="row-amount"><i></i></span><span class="row-time"><i></i></span><span class="row-who"></span></li>').join('');

const MARKS = {
  info: '<path d="M11 10v5.5M11 6.6v.1"/>',
  problem: '<path d="M11 6v6M11 15.4v.1"/>',
  done: '<path d="M6.5 11.5l3 3 6-7"/>',
};

/** A tick for a button that is on. */
export const TICK = `<svg class="tick" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">${MARKS.done}</svg>`;

/**
 * A message in the page: what happened, and one next step. Also for empty lists.
 * @param {{kind?: 'info'|'problem'|'done', title?: string, text: string, html?: string}} message html: buttons or links
 */
export const notice = ({ kind = 'info', title = '', text, html = '' }) => `<div class="notice" data-kind="${kind}">
<svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="9.5"/>${MARKS[kind]}</svg>
<div>${title && `<p class="notice-title">${esc(title)}</p>`}<p>${esc(text)}</p>${html && `<div class="actions">${html}</div>`}</div></div>`;

/** A button that copies. It works on every page that calls `listenForCopy` from dom.js. */
export const copyButton = (text, what) => `<button type="button" class="link" data-copy="${esc(text)}">Copy<span class="sr"> ${esc(what)}</span></button>`;

const outside = (href, text, what) => `<a href="${esc(href)}" target="_blank" rel="noopener">${text}<span class="sr"> ${esc(what)}</span></a>`;

/** A full address with its name, Copy and BscScan. `source`: also the code that is published for this contract. */
export const address = (name, value, { source = false } = {}) => `<div class="address"><span class="address-name">${esc(name)}</span><span>${addressText(value)}</span>
<span class="address-do">${copyButton(value, name)}${outside(addressUrl(value), 'BscScan', name)}${source ? outside(sourceUrl(value), 'Source', name) : ''}</span></div>`;

/** The bar of steps on top of Make a call. Finished steps link back to `#step-1` and so on, unless `links` is off. */
export const steps = (names, current, { links = true } = {}) => `<ol class="steps" aria-label="Steps">${names.map((name, i) => {
  if (i === current) return `<li class="now" aria-current="step">${esc(name)}</li>`;
  if (i > current) return `<li><span>${esc(name)}</span></li>`;
  return `<li class="done">${links ? `<a href="#step-${i + 1}">${esc(name)}</a>` : `<span>${esc(name)}</span>`}</li>`;
}).join('')}</ol>`;

const TASK_WORDS = { next: 'Not started', now: 'In progress', done: 'Done', failed: 'Failed' };
const TASK_MARKS = { next: '', now: '<circle class="dot" cx="11" cy="11" r="4.5"/>', done: MARKS.done, failed: '<path d="M7.5 7.5l7 7M14.5 7.5l-7 7"/>' };

/**
 * What a transaction is doing, one line at a time.
 * @param {{text: string, state: 'next'|'now'|'done'|'failed', note?: string, tx?: string}[]} tasks
 */
export const taskList = (tasks) => `<ol class="tasks">${tasks.map(({ text, state, note = '', tx }) => `<li data-state="${state}">
<svg width="22" height="22" viewBox="0 0 22 22" role="img" aria-label="${TASK_WORDS[state]}"><circle cx="11" cy="11" r="9.5"/>${TASK_MARKS[state]}</svg>
<span>${esc(text)}${note && `<small>${esc(note)}</small>`}</span>${tx ? outside(txUrl(tx), 'See transaction', text) : ''}</li>`).join('')}</ol>`;
