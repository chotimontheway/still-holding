// Home: the list of calls, the filters, the search and the calls this visitor follows.
import { esc } from '../../../shared/format.js';
import { exampleCalls } from '../examples.js';
import { following } from '../follow.js';
import { createRows, measure, oldNotice } from '../rows.js';
import { api } from '../ui/api.js';
import { $, announce, everySecond } from '../ui/dom.js';
import { emptyRows, notice } from '../ui/parts.js';

const EMPTY = {
  exits: 'No exits right now. Good.',
  holding: 'Nobody is holding right now.',
  ended: 'No call has ended yet.',
};
const SEARCH_PAGES = 10; // 200 calls

const list = $('#list'), message = $('#message'), more = $('#more'), filters = $('#filters'), find = $('#find');
const rows = createRows(list), followed = createRows($('#followed')), examples = createRows($('#examples'), { example: true });
let pages = 1, search = '', skew = 0, loadedAt = 0, newest = 0;
let shownAsOf = null; // how old the rows on the page are. null: they do not answer the question that is asked now

const now = () => Math.floor(Date.now() / 1000) + skew;
const filter = () => new FormData(filters).get('filter');

/** Loads as many pages as are open. Only the answer to the newest question is shown. `again`: the question did not change. */
async function load({ again = false } = {}) {
  const turn = ++newest;
  loadedAt = now();
  if (!again) shownAsOf = null;
  try {
    const found = [];
    let answer = { next: '' }, asked = search ? 'all' : filter();
    for (let i = 0; i < (search ? SEARCH_PAGES : pages) && answer.next !== null; i++) {
      answer = await api.calls({ filter: asked, cursor: answer.next });
      found.push(...answer.calls);
    }
    const { skew: off, age } = await measure(answer.asOf);
    if (turn !== newest) return;
    skew = off;
    shownAsOf = now() - age;
    show(search ? found.filter(matches) : found, answer, age);
  } catch (error) {
    if (turn !== newest) return;
    if (shownAsOf !== null) { // the rows and their clocks stay, and say how old they are
      message.innerHTML = oldNotice(now() - shownAsOf) || message.innerHTML;
      return;
    }
    list.replaceChildren();
    more.hidden = true;
    message.innerHTML = notice({ kind: 'problem', title: 'We cannot load the calls right now.', text: error.message, html: '<button type="button" class="btn small" data-again>Try again</button>' });
  }
}

function show(calls, { counts, next }, age) {
  for (const [name, count] of Object.entries(counts)) $(`[data-count="${name}"]`).textContent = count;
  rows.show(calls, now());
  more.hidden = Boolean(search) || next === null;
  const none = Object.values(counts).every((count) => count === 0);
  $('#example').hidden = !none;
  if (none) {
    examples.show(exampleCalls(now()), now());
    message.innerHTML = notice({ title: 'No calls yet.', text: 'When someone locks tokens, the call shows up here.', html: '<a class="btn small" href="/make">Make the first call</a>' });
  } else if (search) {
    message.innerHTML = notice({
      text: calls.length ? `${calls.length} ${calls.length === 1 ? 'call matches' : 'calls match'} "${search}".` : `No call matches "${search}".`,
      html: `${/^\w{1,15}$/.test(search) && !calls.length ? `<a class="btn small line" href="/u/${esc(search)}">Open @${esc(search)}</a>` : ''}<button type="button" class="btn small line" data-all>Show all calls</button>`,
    });
    announce(message.textContent);
  } else if (!calls.length) {
    message.innerHTML = notice({ text: EMPTY[filter()], html: '<button type="button" class="btn small line" data-all>Show all calls</button>' });
  } else {
    message.innerHTML = oldNotice(age);
  }
}

const matches = ({ caller, x, token }) =>
  [caller, x?.handle, token.name, token.symbol, token.address, token.confidential].some((text) => text?.toLowerCase().includes(search.toLowerCase()));

async function loadFollowed() {
  const ids = following();
  $('#following').hidden = !ids.length;
  if (!ids.length) return;
  if (!$('#followed').children.length) $('#followed').innerHTML = emptyRows(Math.min(ids.length, 3));
  const answers = await Promise.allSettled(ids.map((id) => api.call(id)));
  const calls = answers.filter((answer) => answer.status === 'fulfilled').map((answer) => answer.value.call);
  if (calls.length) followed.show(calls, now());
  else if ($('#followed .waiting')) $('#following').hidden = true; // no answer, and nothing from before
}

function reset() {
  filters.reset();
  find.reset();
  [search, pages] = ['', 1];
  load();
}

filters.addEventListener('change', () => { [search, pages] = ['', 1]; find.reset(); load(); });
more.addEventListener('click', () => { pages++; load({ again: true }); });
find.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = find.elements.q.value.trim();
  if (/^@\w{1,15}$/.test(text)) { location.href = `/u/${text.slice(1)}`; return; }
  [search, pages] = [text.replace(/^\$/, ''), 1];
  load();
});
document.addEventListener('click', (event) => {
  if (event.target.closest('[data-again]')) load({ again: true });
  if (event.target.closest('[data-all]')) reset();
});
if (location.hash === '#find') { // after the browser has jumped to the form, because the jump takes the focus away
  const focus = () => setTimeout(() => find.elements.q.focus({ preventScroll: true }));
  if (document.readyState === 'complete') focus(); else addEventListener('load', focus);
}

list.innerHTML = emptyRows(4);
load();
loadFollowed();
everySecond(() => {
  for (const part of [rows, followed, examples]) part.tick(now());
  if (now() - loadedAt >= 60) { load({ again: true }); loadFollowed(); }
});
