// Profile: every call of one X account or wallet. Counts and calls, never a score.
import { isOurs } from '../../../shared/addresses.js';
import { esc, utcDay, words } from '../../../shared/format.js';
import { describe, metaOf, statusAt } from '../../../shared/status.js';
import { createRows, measure, oldNotice } from '../rows.js';
import { api } from '../ui/api.js';
import { $, everySecond, listenForCopy } from '../ui/dom.js';
import { address, addressText, emptyRows, face, notice } from '../ui/parts.js';

const key = decodeURIComponent(location.pathname.split('/')[2] ?? '').replace(/^@/, '');
const isWallet = /^0x[0-9a-fA-F]{40}$/.test(key);
const field = $('#field'), message = $('#message'), rows = createRows($('#list'), { onProfile: true });
let profile = null, skew = 0, loadedAt = 0, drawn = '';

/** Keeps the place of the counts and the status line while they load, so that nothing jumps. */
const WAITING = '<dl class="counts num" aria-hidden="true"><div><dt>&nbsp;</dt><dd>&nbsp;</dd></div></dl><p class="now lead" aria-hidden="true">&nbsp;</p>';

const now = () => Math.floor(Date.now() / 1000) + skew;

async function load() {
  loadedAt = now();
  try {
    const answer = await api.caller(key);
    const { skew: off, age } = await measure(answer.asOf);
    [profile, skew] = [answer, off];
    show(age);
  } catch (error) {
    if (profile) { // the calls on the page keep counting, and say how old they are. The next try comes in a minute.
      message.innerHTML = oldNotice(now() - profile.asOf) || message.innerHTML;
      return;
    }
    $('#list').replaceChildren();
    message.innerHTML = notice({ kind: 'problem', title: 'We cannot show this caller right now.', text: error.message, html: '<button type="button" class="btn small" data-again>Try again</button>' });
  }
}

function show(age) {
  const { calls, wallets, handle } = profile;
  head();
  rows.show(calls, now());
  if (!calls.length) {
    $('#list-title').textContent = `No calls by ${name()}.`;
    message.innerHTML = notice({ text: 'They have not locked anything here. That is not proof of anything else.', html: '<a class="btn small line" href="/#calls">See all calls</a>' });
    return;
  }
  message.innerHTML = oldNotice(age);
  $('#notes').innerHTML = notes().map((text) => `<p>${text}</p>`).join('');
  $('#wallets').hidden = false;
  $('#wallets').innerHTML = `<div class="wrap two"><div><h2>${wallets.length === 1 ? 'The wallet' : `${wallets.length} wallets`}</h2>
<p class="read">${handle ? `Linked to @${esc(handle)} in both directions: a post with the code of a call, and a signature of the wallet.` : 'No X account is confirmed for this wallet.'} The caller may have other wallets that we do not know.</p></div>
<div class="proof">${wallets.map((wallet, i) => address(wallets.length === 1 ? 'Wallet' : `Wallet ${i + 1}`, wallet)).join('')}</div></div>`;
}

const name = () => (profile?.handle ? `@${profile.handle}` : isWallet ? profile?.wallets[0] ?? key : `@${key}`);

/** The coloured top: who it is, the counts, and the newest open call, whose status gives the colour. */
function head() {
  const open = profile?.calls.find((call) => ['Holding', 'ExitAnnounced'].includes(statusAt(call, now())));
  const d = open && describe(open, metaOf(open), now());
  field.classList.toggle('plain', !open);
  field.classList.toggle('waiting', !profile);
  field.dataset.status = d?.field ?? '';
  document.title = `${name()}: Still Holding`;

  const { counts = {}, calls = [], confirmedAt, handle, longestKept } = profile ?? {}, plainWallet = isWallet && !handle;
  const known = [
    isOurs(profile?.wallets[0]) && 'One of our own test wallets',
    calls.length > 0 && (confirmedAt ? `X account confirmed ${utcDay(confirmedAt)}` : 'X account not confirmed'),
    calls.length === 1 && 'First call',
    longestKept && `Longest lock kept: ${words(longestKept)}`,
  ].filter(Boolean).join('. ');
  const shown = [['kept', counts.kept], ['open', counts.open], ['broken', counts.broken]];
  if (counts.late) shown.push(['linked late', counts.late]);

  const html = `<div class="id">${face(plainWallet ? null : name().slice(1), key)}
<div><h1${plainWallet ? ` class="long num">${addressText(name())}` : ` style="--n:${name().length}">${esc(name())}`}</h1><p>${known}</p></div></div>
${!profile ? WAITING : calls.length ? `<dl class="counts num">${shown.map(([word, count]) => `<div><dt>${word}</dt><dd>${count}</dd></div>`).join('')}</dl>` : ''}
${d ? `<p class="now lead num"><a href="/c/${open.id}">${d.short}: $${esc(open.token.symbol)}</a> ${d.row.time}</p>` : ''}`;
  if (html !== drawn) $('#profile').innerHTML = html;
  drawn = html;
}

function notes() {
  const { calls, counts, handle } = profile;
  const account = esc(handle ?? ''), all = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return [
    all > calls.length && `The list shows the newest ${calls.length} calls. The numbers on top count all of them.`,
    handle
      ? 'We list calls made here by this X account. A caller with a new account starts again as "First call". X gives us a name, not a lasting account number.'
      : 'We list calls made here by this wallet.',
    isWallet && handle && `This page shows one wallet of @${account}. <a href="/u/${account}">See all calls by @${account}</a>`,
    counts.late && '"Linked late" means that the X account was confirmed more than 24 hours after the lock, after half of the lock time, or after an exit. Such a call is listed, but it does not count as kept or open.',
    counts.notOpened && `${counts.notOpened} ${counts.notOpened === 1 ? 'call did' : 'calls did'} not open. No promise was confirmed, so ${counts.notOpened === 1 ? 'it is' : 'they are'} listed but not counted.`,
  ].filter(Boolean);
}

listenForCopy();
document.addEventListener('click', (event) => { if (event.target.closest('[data-again]')) load(); });

if (key) {
  head();
  $('#list').innerHTML = emptyRows();
  load();
  everySecond(() => {
    if (profile) { rows.tick(now()); head(); }
    if (now() - loadedAt >= 60) load();
  });
} else {
  location.replace('/#find'); // somebody typed only a part of the address
}
