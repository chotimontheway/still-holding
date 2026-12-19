// Call page: keeps the status the server wrote into the page true while time passes.
import { words } from '../../../shared/format.js';
import { details, lastRead, say, stage } from '../callview.js';
import { startFollow } from '../follow.js';
import { startShare } from '../share.js';
import { $, announce, everySecond, keyOf, listenForCopy, localTimes } from '../ui/dom.js';
import { setHand } from '../ui/grip.js';
import { notice } from '../ui/parts.js';

const ASK_EVERY = { Checking: 4, other: 20 }; // seconds between two looks at the chain
const OLD = 60, TOO_OLD = 600; // without a new look the page first says so, then stops claiming a status

const main = $('#main'), field = $('#stage'), below = $('#details');
let page = JSON.parse($('#page').textContent);
let shown = say(page, page.now ?? 0);
let skew = clockSkew(), askedAt = page.now ?? 0, asking = false, moving = false;

const now = () => Math.floor(Date.now() / 1000) + skew;

/** How far the clock of this device is off. A few seconds are the trip of the page, not the clock. */
function clockSkew() {
  const off = (page.now ?? 0) - Math.floor(Date.now() / 1000);
  return page.now && Math.abs(off) > 15 ? off : 0;
}

/** Looks at the chain again by loading this same page in the background. One way to get the truth, not two. */
async function ask() {
  if (asking) return;
  asking = true;
  askedAt = now();
  try {
    const answer = await fetch(location.pathname, { cache: 'no-store', signal: AbortSignal.timeout(12_000) });
    const html = new DOMParser().parseFromString(await answer.text(), 'text/html');
    const next = JSON.parse($('#page', html).textContent);
    if (next.state === 'ok') {
      const facts = ({ state, call, timeline, range }) => JSON.stringify([state, call, timeline, range]);
      const news = facts(next) !== facts(page);
      page = next;
      skew = clockSkew();
      if (news && sameWords(say(page, now()))) redraw(); // a new status is left to `paint`, which also moves the hand
      const read = $('#read');
      if (read) read.innerHTML = lastRead(page, now());
    }
  } catch { /* offline, or no answer: `paint` says how old the page is */ }
  asking = false;
  paint();
}

/** The status right now. After ten minutes without the chain the page must not claim one. */
const current = () => (page.state === 'ok' && now() - page.checkedAt > TOO_OLD ? { ...page, state: 'unknown' } : page);

/** Each second: the countdown, and the new status at the second it starts. */
function paint() {
  if (page.state === 'missing' || moving) return;
  const seconds = now();
  if (seconds - askedAt >= (ASK_EVERY[shown.status] ?? ASK_EVERY.other)) ask();
  if (page.state === 'unknown') return;
  // After a sleep the clock alone is not enough: an exit may have been announced meanwhile. Wait for the answer.
  if (asking && seconds - page.checkedAt > OLD) return;

  const d = say(current(), seconds);
  if (!sameWords(d)) return change(d);
  shown = d;
  document.title = d.title;
  [...field.querySelectorAll('.facts > div')].forEach((el, i) => setText(el.children[1], d.facts[i].value));
  const bar = $('.clock i', field);
  if (bar) bar.style.width = `${(d.progress * 100).toFixed(1)}%`;
  showAge(seconds);
}

const sameWords = (d) => d.lines.join() === shown.lines.join();
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

/** A line over the details when the last looks at the chain failed. */
function showAge(seconds) {
  const age = seconds - page.checkedAt, old = $('#old');
  if (age <= OLD || age > TOO_OLD) return old?.remove();
  const text = `This page last reached the chain ${words(Math.floor(age / 60) * 60)} ago. The status may have changed.`;
  if (old) return setText($('p', old), text);
  const line = document.createElement('div');
  line.id = 'old';
  line.className = 'wrap sec-note';
  line.innerHTML = notice({ kind: 'problem', text, html: '<button type="button" class="btn small" data-again>Try again</button>' });
  $('.follow', below).after(line);
}

/** A new status while the page is open: the field fades and the hand moves, then the words change. */
async function change(d) {
  moving = true;
  main.dataset.status = d.field;
  announce(d.spoken ?? d.title);
  await setHand($('.grip', field), d.pose, { label: d.label, title: d.alt });
  moving = false;
  redraw();
}

function redraw() {
  const view = current();
  shown = say(view, now());
  main.dataset.status = shown.field;
  document.title = shown.title;
  field.innerHTML = stage(view, now());
  const mine = $('#your-call', below); // the caller's own panel is alive, so it moves over as it is
  below.innerHTML = details(view, now());
  if (mine) $('#your-call', below)?.replaceWith(mine);
  localTimes(main);
  follow.paint();
}

/** Kept and Exit announced move once, the first time this device sees them. */
function firstView() {
  const from = { Kept: 'holding', ExitAnnounced: 'holding' }[shown.status], key = keyOf(`seen:${page.call?.id}:${shown.status}`);
  if (!from || localStorage.getItem(key)) return;
  localStorage.setItem(key, '1');
  const grip = $('.grip', field), drawing = { label: shown.label, title: shown.alt };
  setHand(grip, from, { ...drawing, jump: true });
  setHand(grip, shown.pose, drawing);
}

/** The caller's own panel. It loads only for a device that used a wallet here, or on a tap. */
async function showMine({ asked }) {
  const el = $('#your-call');
  if (!el) return;
  const { mountYourCall } = await import('../your-call.js');
  await mountYourCall(el, page.call, { asked, onChange: ask });
  if (asked) el.scrollIntoView({ block: 'center' });
}

const follow = startFollow(() => page.call);
startShare(() => ({ page, now: now() }));
listenForCopy();
localTimes(main);
document.addEventListener('click', (event) => {
  if (event.target.closest('[data-again]')) ask();
  if (event.target.closest('[data-mine]')) showMine({ asked: true });
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) ask(); });
const [visit] = performance.getEntriesByType('navigation');
if (visit?.type === 'back_forward') { skew = 0; ask(); } // the browser may have kept an old copy of the page
firstView();
if (localStorage.getItem('sh-wallet')) showMine({ asked: false });
everySecond(paint);
