// "Your call": what the caller can do with a call, and what the one chosen viewer can read.
import { isAddress, isAddressEqual, parseEventLogs, zeroAddress } from 'viem';
import { ABI, ADDR } from '../../../shared/chain.js';
import { amount, esc, noticeWords, parseAmount, short, utc, words } from '../../../shared/format.js';
import { CHECK_WINDOW, statusAt } from '../../../shared/status.js';
import { $, announce, everySecond, focusOn } from '../ui/dom.js';
import { api } from '../ui/api.js';
import { addressText, notice } from '../ui/parts.js';
import { explain } from '../errors.js';
import { chain, onWallet, restore, wallet } from '../wallet.js';
import { mountClaim } from './claim.js';
import { gate, listenForWallet, walletLine } from './gate.js';
import { openingStep, readCall } from './opening.js';
import { Stopped, closeTx, encryptStep, openTx, run, txStep, zama } from './run.js';

const GAS = 150_000_000_000_000n; // wei for the dearest action here
const now = () => Math.floor(Date.now() / 1000);
const same = (a, b) => Boolean(a && b) && isAddressEqual(a, b);
const ACTIVE = ['Holding', 'ExitAnnounced'];

/**
 * @param {HTMLElement} el
 * @param {object} call see mountYourCall
 * @param {{onChange: () => void, asked?: boolean}} options asked: the visitor opened it, so say it when this is not their call
 * @returns {Promise<boolean>} whether the panel has something for this wallet
 */
export async function mountPanel(el, call, { onChange, asked = false }) {
  const token = `$${call.token.symbol}`, confidential = call.token.confidential, place = `call-${call.id}`;
  const vault = (functionName, ...args) => ({ address: ADDR.vault, abi: ABI.vault, functionName, args: [BigInt(call.id), ...args] });

  let state = null;   // the call on the chain
  let mine = null;    // { locked, free } in this tab, after the caller asked for it
  let view = 'main';  // which part of the panel is open
  let busy = false, message = '', sending = ''; // sending: what `doPart` last put on the page

  await restore();
  const role = () => (same(wallet?.address, call.caller) ? 'caller' : same(wallet?.address, state?.viewer ?? call.viewer) ? 'viewer' : null);
  if (!asked && !role()) return false;
  listenForWallet();

  const load = async () => { state = await readCall(call.id); };
  const status = () => statusAt(state, now());
  const shown = () => state.viewer !== zeroAddress;
  const isFree = () => ['Kept', 'Broken'].includes(status());

  el.innerHTML = '<section class="yours" aria-labelledby="yours-title"><div data-part="view"></div><div data-part="run"></div></section>';
  const part = (name) => $(`[data-part="${name}"]`, el);

  // ---- what is on the page ----

  const button = (go, text, kind = 'line') => `<button type="button" class="btn ${kind}" data-go="${go}">${text}</button>`;
  const back = '<button type="button" class="link" data-go="main">Back</button>';
  const fact = (name, value) => `<div><dt>${name}</dt><dd>${value}</dd></div>`;

  function mainView() {
    const s = status(), active = ACTIVE.includes(s), show = button('show', 'Show my amount', 'line small');
    const later = statusAt(state, now() + state.notice); // what an exit announced now would end in
    let facts = '', actions = '', more = '';

    if (active || isFree()) {
      facts = fact('Locked now', mine ? `${amount(mine.locked)} ${esc(token)}` : show);
      if (active) facts += fact('Still free to take out', mine ? `${amount(mine.free)} ${esc(token)}` : '<span class="quiet">Hidden</span>');
      if (s === 'ExitAnnounced') facts += fact('You can take everything out in', `<span data-part="left"></span>`);
    }
    if (active) {
      actions = button('take', 'Take some out') + (!shown() ? button('viewer', 'Let one wallet see the amount') : '');
      if (!call.x) actions += button('claim', 'Confirm my X account');
      else if (!call.firstPost) actions += button('first', 'Add my first post');
      if (s === 'Holding') {
        if (later === 'Kept') more = `<p class="note">Your lock ends in ${words(state.deadline - now())}, sooner than the ${words(state.notice)} notice. Just wait, and the call is kept.</p>`;
        else actions += button('exit', 'Announce exit', 'link');
      }
    }
    if (isFree()) actions = mine?.locked === 0n ? '<p>Everything is out. Nothing of yours is left here.</p>' : button('all', 'Take everything out', '');
    if (s === 'Checking') {
      const late = now() >= state.lockedAt + CHECK_WINDOW;
      more = late ? '<p>Zama has not answered for 24 hours. You can take your tokens back.</p>' : '<p>Zama is checking one yes or no. The call opens by itself when the answer is on the chain.</p>';
      actions = late ? button('back', 'Take tokens back', '') : now() > state.lockedAt + 60 ? button('open', 'It takes too long, open it myself') : '';
    }
    if (s === 'NotOpened' || s === 'TakenBack') more = `<p>The tokens are back in your encrypted balance. <a href="/make">Make another call</a></p>`;
    if (shown()) more += `<p class="note any">You let one wallet see the amount: ${addressText(state.viewer)}</p>`;
    return `<h2 id="yours-title">Your call</h2><p class="note">Only you see this part.</p>
${facts && `<dl class="amounts num">${facts}</dl>`}${message}${more}${actions && `<div class="actions">${actions}</div>`}`;
  }

  const takeView = () => `<h2 id="yours-title">Take some out</h2>
<p class="read">You can take out up to 20% of what you locked and keep your promise. Everyone sees that you took something out, not how much.</p>
<p class="read"><b>Keep these encrypted, or sell them at the private desk and keep the USDC encrypted too.</b> If you convert either one back to normal, people can work out how much you locked.</p>
${message}${mine ? `<form class="read" novalidate><label class="ask"><b>How much?</b><span class="box"><input name="units" inputmode="decimal" autocomplete="off"><span>${esc(token)}</span></span><span data-part="hint" class="note"></span></label>
${send()}</form>` : `<div class="actions">${button('show', 'Show how much I can take out', '')}${back}</div>`}`;

  const viewerView = () => `<h2 id="yours-title">Let one wallet see the amount</h2>
<p class="read">This wallet will be able to read this amount for good, and could prove it to everyone. Everyone can see which wallet you pick.</p>
<p class="read">You can do this once for this call, for one wallet. It sees the amount as it is now, not later changes.</p>
<form class="read" novalidate><label class="ask"><b>Wallet address</b><span class="box"><input name="address" autocomplete="off" spellcheck="false" placeholder="0x"></span><span data-part="hint" class="note"></span></label>
${send()}</form>`;

  const exitView = () => `<h2 id="yours-title">Announce your exit?</h2>
<p class="read">This marks the call <b>broken for good</b>. It cannot be undone, and everyone following gets a notice now.</p>
<p class="read">You can take everything out in ${noticeWords(state.notice)}, at about ${utc(now() + state.notice)}.</p>
<form novalidate>${send()}</form>`;

  /** The end of a form: its button, or what has to be done first, and always a way back. */
  function doPart() {
    const first = gate(GAS), exit = view === 'exit', leave = exit ? button('main', 'Keep holding') : back;
    if (first) return `${first}<div class="actions">${leave}</div>`;
    return exit ? `<div class="actions"><button class="btn danger">Announce exit and break this call</button>${leave}</div>`
      : `<div class="actions"><button class="btn">${view === 'take' ? 'Take it out' : 'Let this wallet see it'}</button>${leave}</div>${walletLine()}`;
  }
  const send = () => `<div data-part="do">${sending = doPart()}</div>`;

  const viewerOnly = () => `<h2 id="yours-title">The caller let you see the amount</h2><p class="note">As it was when the caller let you in. Only you see this part.</p>
<dl class="amounts num">${fact('Locked then', mine ? `${amount(mine.locked)} ${esc(token)}` : button('seen', 'Show the amount', 'line small'))}</dl>${message}`;

  const stranger = () => `<h2 id="yours-title">Open your part</h2>${wallet
    ? `<div class="after">${notice({ title: 'This is not your call.', text: `The caller is ${call.caller}, and your wallet is ${wallet.address}.`, html: '<button type="button" class="btn line small" data-wallet="choose">Use another wallet</button>' })}</div>`
    : gate(0n)}`;

  function paint() {
    const views = { main: mainView, take: takeView, viewer: viewerView, exit: exitView, claim: () => claimView('Confirm your X account'), first: () => claimView('Add your first post') };
    const html = !role() ? stranger() : role() === 'viewer' ? viewerOnly() : views[view]();
    part('view').innerHTML = busy ? `<h2 id="yours-title">Your call</h2>` : html;
    if (!busy && role() === 'caller') {
      if (view === 'take' && mine) hint();
      if (view === 'claim' || view === 'first') openClaim();
    }
    paintLeft();
  }
  const paintLeft = () => { const left = part('left'); if (left) left.textContent = short(state.exitAt - now()); };

  const claimView = (title) => `<h2 id="yours-title">${title}</h2><div class="read" data-part="claim"></div><div class="actions">${back}</div>`;
  const openClaim = () => mountClaim(part('claim'), { ...state, id: call.id, symbol: call.token.symbol }, {
    first: view === 'first', onDone: (changed) => { call = { ...call, x: changed.x, firstPost: changed.firstPost }; onChange(); },
  });

  // ---- what the buttons do ----

  async function readMine() {
    const { askToRead, read } = await zama();
    await askToRead(confidential);
    const [locked, free] = await Promise.all([read(ADDR.vault, state.locked), read(ADDR.vault, state.allowance)]);
    mine = { locked, free };
  }

  /** The viewer may read the amount of one moment. Its handle is in the event, because later withdrawals make a new one. */
  async function readSeen() {
    const { askToRead, read } = await zama();
    await askToRead(confidential);
    const { timeline } = await api.call(call.id).catch(() => ({ timeline: [] }));
    const tx = timeline.find(({ kind }) => kind === 'viewer')?.tx;
    const logs = tx ? (await chain.getTransactionReceipt({ hash: tx })).logs : [];
    const event = parseEventLogs({ abi: ABI.vault, logs, eventName: 'ViewerAllowed' }).find(({ args }) => args.id === BigInt(call.id));
    mine = { locked: await read(ADDR.vault, event?.args.amount ?? state.locked), free: 0n };
  }

  async function reveal(work, target) {
    busy = true; // the wallet may change its network meanwhile, and that repaints
    target.disabled = true;
    target.textContent = 'Reading. Your wallet may ask for a signature, which costs nothing.';
    message = '';
    try { await work(); } catch (error) { message = notice({ ...explain(error), kind: 'problem' }); }
    busy = false;
    paint();
    focusOn($('#yours-title', el));
  }

  /** Runs the steps of one action, then shows the panel again with `done()`. */
  async function act(steps, done) {
    busy = true; message = '';
    paint();
    try {
      await run(part('run'), steps);
      message = `<div class="after">${done()}</div>`;
      view = 'main';
      onChange();
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
    }
    part('run').innerHTML = '';
    busy = false;
    await load().catch(() => {});
    if (mine?.locked) await readMine().catch(() => { mine = null; });
    paint();
    focusOn($('#yours-title', el));
  }
  const ok = (title, text, html) => notice({ kind: 'done', title, text, html });

  /** Takes some out, or picks up the withdrawal that was sent before a reload. */
  function take(units, hash) {
    let encrypted, handle, moved;
    return act([
      ...(hash ? [] : [encryptStep(ADDR.vault, units, (result) => { encrypted = result; })]),
      txStep({
        place, hash, kind: 'take', keep: true, text: hash ? 'Your last withdrawal' : 'Take it out', call: () => vault('withdraw', ...encrypted),
        then: ({ logs }) => { handle = parseEventLogs({ abi: ABI.vault, logs, eventName: 'WithdrawalMade' })[0].args.amount; },
      }),
      {
        text: 'Read the result on your device', sent: true,
        async work() {
          const { askToRead, read } = await zama();
          await askToRead(confidential);
          moved = await read(confidential, handle); // the chain looks the same when nothing moved
          await load();
          await readMine();
          closeTx(place);
        },
      },
    ], () => (moved === 0n
      ? notice({ title: 'Nothing moved.', text: `You asked for more than your 20% allowance. You can still take out up to ${amount(mine.free)} ${token}. Only you can see this message.`, html: button('take', 'Change amount', 'small') })
      : ok(`${amount(moved)} ${token} is in your encrypted balance.`, 'Only you can see this message. Your promise still holds.', '<a class="btn small" href="/desk?side=sell">Sell at the private desk</a>')));
  }

  /** An action of one transaction. `hash`: it was sent before a reload. */
  const simple = (kind, text, request, title, note, hash) => act([txStep({
    place, kind, text, hash, call: () => request,
    then: () => { if (kind === 'all') mine = { locked: 0n, free: 0n }; },
  })], () => ok(title, note));

  async function submit(form) {
    if (view === 'exit') {
      await simple('exit', 'Announce the exit', vault('announceExit'), 'Your exit is announced.', `This call can no longer be kept. You can take everything out in ${noticeWords(state.notice)}.`);
    } else if (view === 'viewer') {
      const address = form.elements.address.value.trim();
      if (!isAddress(address)) return hint('Paste the full address. It starts with 0x and has 42 characters.');
      if (same(address, wallet.address)) return hint('This is your own wallet. You can already read it.');
      await simple('viewer', 'Let this wallet see the amount', vault('allowViewer', address), 'Done. This wallet can read the amount now.', `Send ${address} the link to this page. It can connect there and read the amount.`);
    } else {
      const units = parseAmount(form.elements.units.value);
      if (!units) return hint('Write the amount like 1,500 or 1.5');
      if (units > mine.free) return hint(`You can take out up to ${amount(mine.free)} ${token}.`);
      await take(units);
    }
    return undefined;
  }

  /** The line under the field of an open view. */
  function hint(problem = '') {
    const line = part('hint'), input = line.parentElement.querySelector('input');
    input.setAttribute('aria-invalid', Boolean(problem));
    line.className = problem ? 'error' : 'note';
    line.textContent = problem;
    if (problem) { input.focus(); announce(problem); }
    if (!problem && view === 'take') {
      line.innerHTML = `You can take out up to ${amount(mine.free)}. Only you can see this. <button type="button" class="link" data-go="most">Use all</button>`;
    }
  }

  const GO = {
    show: (target) => reveal(readMine, target),
    seen: (target) => reveal(readSeen, target),
    most: () => { $('input', el).value = amount(mine.free); hint(); },
    open: () => act([openingStep('Wait for the answer of Zama', () => call.id)], () => ok('The answer is on the chain.', 'The status of this page is up to date.')),
    all: () => simple('all', 'Take everything out', vault('withdrawAll'), 'Everything is in your encrypted balance.', 'You can sell it at the private desk, or lock it again.'),
    back: () => simple('back', 'Take the tokens back', vault('takeBack'), 'Your tokens are back.', 'They are in your encrypted balance.'),
  };
  el.addEventListener('click', ({ target }) => {
    const go = target.closest('[data-go]');
    if (!go || busy) return;
    if (GO[go.dataset.go]) { GO[go.dataset.go](go); return; }
    view = go.dataset.go; message = '';
    paint();
    part('view').scrollIntoView({ block: 'nearest' });
    const field = view !== 'claim' && $('input', part('view'));
    if (field) field.focus({ preventScroll: true }); else focusOn($('#yours-title', el));
  });
  el.addEventListener('submit', (event) => { if (view === 'claim' || view === 'first') return; event.preventDefault(); if (!busy) submit(event.target); });
  el.addEventListener('input', () => { if (part('hint') && view !== 'claim') hint(); });

  // ---- start ----

  await load();
  let last = `${status()}`, address = wallet?.address;
  paint();
  onWallet(() => {
    if (busy) return;
    if (view === 'main' || wallet?.address !== address) { address = wallet?.address; paint(); return; }
    const box = part('do'), html = box && doPart(); // only this part, so that a typed number or address stays
    if (box && html !== sending) box.innerHTML = sending = html;
  });
  everySecond(() => {
    paintLeft();
    if (!busy && status() !== last) { last = status(); if (view === 'main') paint(); }
  });

  const open = openTx(place);
  if (open && open.wallet === wallet?.address) {
    if (open.kind === 'take') take(null, open.hash);
    else simple(open.kind, 'Your last transaction', null, 'It went through.', 'The page shows the new state.', open.hash);
  }
  return true;
}
