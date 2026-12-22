// Make a call: get tokens, set the promise, lock, post on X. Closing the tab loses nothing that was sent.
import { encodeAbiParameters, parseEventLogs } from 'viem';
import { ABI, ADDR } from '../../../shared/chain.js';
import { amount, esc, noticeWords, parseAmount, percent, words } from '../../../shared/format.js';
import { rangeOf } from '../../../shared/range.js';
import { LEVEL_BPS, describe, minimumUnits, neededUnits } from '../../../shared/status.js';
import { $, announce, everySecond, focusOn, keyOf, listenForCopy, localTimes } from '../ui/dom.js';
import { api } from '../ui/api.js';
import { setHand } from '../ui/grip.js';
import { POSES, hand } from '../ui/hand.js';
import { bar, notice, steps as stepBar, time } from '../ui/parts.js';
import { moveRange, rangeBar } from '../ui/rangebar.js';
import { explain } from '../errors.js';
import { chain, onWallet, restore, wallet } from '../wallet.js';
import { mountClaim } from '../forms/claim.js';
import { mountConvert, plain, usdc } from '../forms/convert.js';
import { FAUCET, FAUCET_RULE, OTHER_WAYS, gate, listenForWallet, walletLine } from '../forms/gate.js';
import { countCalls, openingStep, readCall, readStatus } from '../forms/opening.js';
import { READING, Stopped, balanceStep, closeTx, encryptStep, onMoved, openTx, run, txStep, zama } from '../forms/run.js';
import { loadToken, mountPicker } from '../forms/picker.js';
import { mountTrade } from '../forms/trade.js';

const STEPS = ['Get tokens', 'Set your promise', 'Lock', 'Post on X'];
const DAYS = [1, 3, 7, 30, 90], HOURS = [1, 6, 24];
const DAY = 86_400, HOUR = 3_600;
const LOCK_GAS = 250_000_000_000_000n; // wei, with room to spare

const main = $('#main');
let leave = () => {}; // stops the forms of the step that is on the page
let isFirst = true;

/** Puts a step on the page. After the first one the focus goes to its heading, so that a screen reader says what is new. */
function draw(step, html) {
  leave();
  leave = () => {};
  main.innerHTML = html;
  document.title = `Step ${step} of ${STEPS.length}, ${STEPS[step - 1]}: Still Holding`;
  localTimes(main);
  window.scrollTo(0, 0);
  if (!isFirst) focusOn($('h1', main));
  isFirst = false;
}

/**
 * What survives a reload: the token, the public terms, and what was sent. Never an amount.
 * `after`: how many calls there were before this one, so that a lock is found even when its hash got lost.
 */
const KEY = keyOf('sh-make');
const fresh = { step: 1, from: 'desk', token: null, level: null, days: 7, hours: 6, after: null, id: null };
let draft = { ...fresh, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
const keep = (change) => { draft = { ...draft, ...change }; localStorage.setItem(KEY, JSON.stringify(draft)); };
const startOver = () => { localStorage.removeItem(KEY); draft = { ...fresh, token: draft.token }; lockUnits = null; balance = null; show(2); };

// Only in this tab. `had`: whether this wallet ever had encrypted USDC and this encrypted token. Everyone can see that much,
// so it needs no signature. null: not known.
let balance = null, lockUnits = null, had = null;

const token = () => `$${draft.token.symbol}`;
const top = (step, links) => `<div class="wrap">${stepBar(STEPS, step - 1, { links })}</div>`;

// ---- the preview beside steps 1 to 3 ----

/** What the call page will say. Grey, because nothing is proven before the chain says yes. */
function previewFacts(step) {
  const isSet = draft.level !== null;
  return [
    ['Has at least', isSet ? `${share()} of supply` : 'You choose'],
    ['Locked for', isSet || step > 1 ? words(draft.days * DAY) : 'You choose'],
  ].map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('');
}

/** The right side of a step: the preview, and under it what others can find out. */
const aside = (step, html) => `<aside class="beside"><div class="draft" data-status="checking">
<p>What people will see, once it is locked</p><dl class="facts num" id="preview">${previewFacts(step)}</dl>
<div class="grip">${hand(POSES.holding, { label: draft.token.symbol })}</div></div>
<div class="side stack" id="aside">${html}</div></aside>`;

// ---- 1. Get tokens ----

const toEncrypt = 'Everyone will see this number. Convert clearly more than you plan to';

function getTokens() {
  const way = (value, text, small) => `<label><input type="radio" name="from" value="${value}"${draft.from === value ? ' checked' : ''}>${text}<small>${small}</small></label>`;
  draw(1, `${top(1)}<div class="wrap two make">
<div><h1>Make a call</h1>
<p class="lead read">Lock tokens, promise a minimum, and let people check that you still hold. You need a wallet and some <a href="${FAUCET}" target="_blank" rel="noopener">free test BNB</a>. ${FAUCET_RULE} The BNB Chain docs list <a href="${OTHER_WAYS}" target="_blank" rel="noopener">other ways to get test BNB</a>.</p>
<div id="picker"></div>
<fieldset id="ways"><legend>Where do the tokens come from?</legend><div class="opts wide">
${way('desk', 'Buy at the private desk', 'Outsiders see that you bought, not how much.')}
${way('own', 'Use tokens I already have', 'Converting them shows that amount to everyone.')}</div></fieldset>
<ol class="todo" id="todo"></ol>
<div class="next"><p id="balance" class="any"></p><div class="actions"><button type="button" class="btn" id="next"></button></div></div></div>
${aside(1, '')}</div>`);

  let closeForms = () => {}, tasks = [], current = -1, isOpen = true;

  const connect = {
    title: 'Connect a wallet', note: 'It needs a little test BNB for fees.',
    isDone: () => wallet && !gate(LOCK_GAS),
    mount(el) {
      const paint = () => { el.innerHTML = gate(LOCK_GAS) || walletLine(); };
      paint();
      return onWallet(paint);
    },
  };
  const getUsdc = {
    title: 'Get encrypted USDC', note: 'Written cUSDC. The desk takes it, so nobody sees what you spend.', place: 'make:usdc',
    isDone: () => had?.usdc,
    mount: (el) => mountConvert(el, { asset: usdc, place: 'make:usdc', note: `${toEncrypt} spend.` }),
  };
  const buy = () => ({
    title: `Buy ${esc(token())}`, note: 'Everyone sees that you bought, not how much.', place: 'make:order',
    isDone: () => had?.token,
    mount: (el) => mountTrade(el, { symbol: draft.token.symbol, place: 'make:order' }),
  });
  const encryptOwn = () => ({
    title: `Convert your ${esc(token())} to encrypted`, note: 'Everyone sees how many you convert, not how many you lock.', place: 'make:wrap',
    isDone: () => had?.token,
    mount: (el) => mountConvert(el, { asset: plain(draft.token), place: 'make:wrap', note: `${toEncrypt} lock, and keep the rest encrypted.` }),
  });

  const showWay = () => {
    closeForms();
    const hasDesk = draft.token.confidential.toLowerCase() === ADDR.cToken.toLowerCase(), isDesk = hasDesk && draft.from === 'desk';
    $('#ways').hidden = !hasDesk;
    tasks = isDesk ? [connect, getUsdc, buy()] : [connect, encryptOwn()];
    $('#todo').innerHTML = tasks.map(({ title, note }, i) => `<li><details name="todo"><summary><i>${i + 1}</i>
<span><b>${title}</b><span class="sr"></span><small>${note}</small></span></summary><div class="todo-body"></div></details></li>`).join('');
    const stops = tasks.map(({ mount }, i) => mount($('.todo-body', $('#todo').children[i])));
    closeForms = () => stops.forEach((stop) => stop());
    $('#aside').innerHTML = isDesk ? deskAside() : ownAside();
    current = -1;
    look();
  };

  /** Ticks what is done, opens the first thing that is not, and shows the way on as soon as there is something to lock. */
  function paintTasks() {
    const lines = [...$('#todo').children], running = tasks.findIndex(({ place }) => place && openTx(place));
    const next = running !== -1 ? running : had?.token ? -1 : tasks.findIndex(({ isDone }) => !isDone());
    lines.forEach((line, i) => {
      const isDone = Boolean(tasks[i].isDone());
      line.className = isDone ? 'done' : '';
      $('.sr', line).textContent = isDone ? ', done' : '';
    });
    if (next !== -1 && next !== current) {
      const wasHere = current !== -1 && (document.activeElement === document.body || lines[current].contains(document.activeElement));
      for (const line of lines) $('details', line).open = line === lines[next];
      if (wasHere) $('summary', lines[next]).focus({ preventScroll: true });
    }
    current = next;

    const button = $('#next');
    button.hidden = Boolean(wallet && had && !had.token);
    button.classList.toggle('line', !had?.token);
    button.textContent = had?.token ? 'Next: set your promise' : `I already have encrypted ${token()}`;
    paintBalance();
  }

  async function look() {
    const { confidential } = draft.token, address = wallet?.address;
    const contracts = [ADDR.cUsdc, confidential].map((held) => ({ address: held, abi: ABI.confidential, functionName: 'confidentialBalanceOf', args: [address] }));
    const found = address ? await chain.multicall({ allowFailure: false, contracts }).catch(() => null) : null;
    if (!isOpen || draft.token.confidential !== confidential || wallet?.address !== address) return;
    had = found && { usdc: BigInt(found[0]) > 0n, token: BigInt(found[1]) > 0n };
    paintTasks();
  }

  const closePicker = mountPicker($('#picker'), {
    token: draft.token,
    onPick: (picked) => {
      [balance, lockUnits, had] = [null, null, null];
      keep({ token: picked });
      $('.draft .grip').innerHTML = hand(POSES.holding, { label: picked.symbol });
      showWay();
    },
  });
  $('#ways').addEventListener('change', ({ target }) => { keep({ from: target.value }); showWay(); });
  $('#next').addEventListener('click', () => show(2));
  const stopWatching = onWallet(look), stopMoved = onMoved(() => { balance = null; look(); });
  leave = () => { isOpen = false; closeForms(); closePicker(); stopWatching(); stopMoved(); };
  showWay();
}

const deskAside = () => `<h2>What outsiders see</h2>
<p><b>They see</b> your wallet, the token, the price, and that you bought.</p>
<p><b>They do not see</b> how much you spent or how much you got.</p>
<p>They can work out the most it could be: from the limit of one order, and from the USDC you convert in public. So convert clearly more than you spend.</p>`;
const ownAside = () => `<h2>What outsiders see</h2>
<p><b>They see</b> how many ${esc(token())} you convert. That is the most you could lock.</p>
<p><b>They do not see</b> how many of them you lock afterwards.</p>
<p>So convert more than you lock. If you lock all of it, the number is easy to guess.</p>
<p>Keep the rest encrypted or sell it at the private desk. If you convert it back, people can subtract it.</p>`;

/** The line with the encrypted balance in step 1. */
function paintBalance(problem = '') {
  const line = $('#balance');
  if (!line) return;
  if (!wallet || !had) { line.innerHTML = ''; return; }
  if (!had.token) { line.innerHTML = `This wallet has no encrypted ${esc(token())} yet.`; return; }
  if (balance === null) {
    line.innerHTML = `Your encrypted ${esc(token())} balance is hidden. <button type="button" class="link" data-do="show">Show</button>${problem && `<br><span class="error">${esc(problem)}</span>`}`;
    return;
  }
  const level = bestLevel(balance);
  line.innerHTML = `You have <b>${amount(balance)} encrypted ${esc(token())}</b>. ${level === -1
    ? `The smallest promise needs ${amount(neededUnits(minimumUnits(draft.token.supplyUnits, 0)), { up: true })}.`
    : `That is enough to promise ${percent(LEVEL_BPS[level], 10_000)} of supply.`} Only you can see this.`;
}

async function readBalance() {
  const { confidential } = draft.token, { askToRead, balanceOf } = await zama();
  await askToRead(confidential);
  const units = await balanceOf(confidential);
  if (draft.token.confidential === confidential) balance = units; // or another token was chosen while this one was read
  return units;
}

/** The highest promise this amount can meet, -1 when none. */
const bestLevel = (units) => LEVEL_BPS.findLastIndex((_, level) => units >= neededUnits(minimumUnits(draft.token.supplyUnits, level)));

// ---- 2. Set your promise ----

const UNKNOWN = { orders: [], usdcFromElsewhere: true, publicUsdcWrapped: '0', lowestBuyPriceE12: null, tokensFromElsewhere: true, publicTokensWrapped: '0' };
let outside = UNKNOWN; // what outsiders know about this wallet, from our server

/** The range others will see. An upper limit under the real amount means our server missed a deposit: then it is not known. */
function rangeFor(level) {
  const range = rangeOf({ ...outside, min: minimumUnits(draft.token.supplyUnits, level) });
  return lockUnits !== null && range.high !== null && range.high < lockUnits ? { ...range, high: null, narrow: false } : range;
}

/** A warning when outsiders could come close to the real number, or ''. */
function guessable(range) {
  if (lockUnits === null || range.high === null) return '';
  const most = `${amount(range.high, { digits: 0, up: true })} ${token()}`;
  if (lockUnits * 5n >= range.high * 4n) {
    return notice({ kind: 'problem', title: 'People can guess your number.', text: `From your public steps they know that you lock at most ${most}. You are locking almost exactly that. Lock less, or get more tokens first.` });
  }
  return range.narrow
    ? notice({ kind: 'problem', title: 'This range is narrow.', text: `Your minimum is close to ${most}, the most you could lock. Promise less, or get more tokens first.` }) : '';
}

function setPromise() {
  outside = UNKNOWN;
  const option = (name, value, text, small = '') => `<label><input type="radio" name="${name}" value="${value}">${text}${small && `<small>${small}</small>`}</label>`;
  draw(2, `${top(2)}<form class="wrap two make" novalidate>
<div><h1>Set your promise</h1><p class="muted">You cannot change these after you lock.</p>
<div id="known"></div>
<fieldset><legend>How much will you say you hold, at least?</legend><div class="opts num">${LEVEL_BPS.map((bps, level) =>
    option('level', level, percent(bps, 10_000), amount(minimumUnits(draft.token.supplyUnits, level), { digits: 0, up: true }))).join('')}</div>
<p class="note">You may promise less than you could. People will guess that you picked the highest one you can meet.</p></fieldset>
<fieldset><legend>For how long?</legend><div class="opts num">${DAYS.map((days) => option('days', days, words(days * DAY))).join('')}</div></fieldset>
<fieldset><legend>If you leave early, how much warning do people get?</legend><div class="opts num">${HOURS.map((hours) => option('hours', hours, noticeWords(hours * HOUR))).join('')}</div></fieldset>
<div id="go"></div></div>
${aside(2, `<h2>What outsiders can work out</h2><div id="range"></div>
<ul class="know"><li>${MARK.yes}<span>Your wallet, the token, the deadline and this range</span></li>
<li>${MARK.no}<span>Not the amount you lock. Not what you take out.</span></li></ul>
<div id="mine" class="stack"></div>`)}</form>`);

  const form = $('form', main);
  form.elements.days.value = draft.days;
  form.elements.hours.value = draft.hours;

  /** Everything that depends on the amount, the terms or the wallet. */
  const paint = () => {
    const text = form.elements.units?.value.trim() ?? '', units = text ? parseAmount(text) : null;
    let problem = '';
    if (text && units === null) problem = 'Write the amount like 1,500,000';
    else if (units !== null && units > balance) problem = `You have ${amount(balance)} ${token()}. Enter an amount up to that.`;
    else if (units !== null && bestLevel(units) === -1) problem = `The smallest promise needs at least ${amount(neededUnits(minimumUnits(draft.token.supplyUnits, 0)), { up: true })} ${token()}.`;
    lockUnits = problem ? null : units;

    // A promise that this amount cannot meet is never sent: a failed call would tell everyone that the amount is small.
    const most = lockUnits ?? balance, best = most === null ? LEVEL_BPS.length - 1 : bestLevel(most);
    if (draft.level > best) keep({ level: null });
    [...form.elements.level].forEach((input, level) => {
      input.disabled = level > best;
      input.checked = level === draft.level;
      const small = input.parentElement.querySelector('small');
      small.textContent = level > best ? 'Needs more tokens' : amount(minimumUnits(draft.token.supplyUnits, level), { digits: 0, up: true });
    });
    const tooLong = [...form.elements.hours].at(-1); // a notice as long as the lock could never be used
    tooLong.parentElement.hidden = draft.days === 1;
    if (draft.days === 1 && draft.hours === 24) { keep({ hours: 6 }); form.elements.hours.value = 6; }

    const hint = $('#units-hint');
    if (hint) {
      form.elements.units.setAttribute('aria-invalid', Boolean(problem));
      hint.className = problem ? 'error' : 'note';
      hint.innerHTML = problem ? `${esc(problem)}${bestLevel(balance) === -1 ? ' <a href="#step-1">Get more tokens</a>' : ''}` : `Only you can see this number. You have ${amount(balance)}. <button type="button" class="link" data-do="all">Use all</button>`;
    }

    $('#preview').innerHTML = previewFacts(2);
    const range = rangeFor(draft.level ?? 0), el = $('#range .range');
    if (draft.level === null) $('#range').innerHTML = '<p class="note">Choose a minimum to see the range.</p>';
    else if (el) moveRange(el, range, draft.token.supplyUnits);
    else $('#range').innerHTML = rangeBar(range, draft.token.supplyUnits);
    $('#mine').innerHTML = lockUnits === null ? '' : `<p>Only you see this: you are locking <b>${amount(lockUnits)} ${esc(token())}</b>. You can take out up to ${amount(lockUnits / 5n)} and keep your promise.</p>${balance > lockUnits
      ? '<p class="note">Keep the rest encrypted or sell it at the private desk. If you convert it back in public, people can subtract it.</p>' : ''}${range.high === null
      ? '<p class="note">We cannot work out an upper limit right now. After the lock, the call page shows one if there is one.</p>' : ''}`;
    const missing = [lockUnits === null && 'an amount', draft.level === null && 'a minimum'].filter(Boolean).join(' and ');
    $('#go').innerHTML = gate(LOCK_GAS) || (balance === null ? '' : `${guessable(range)}<div class="actions"><button class="btn"${missing ? ' disabled' : ''}>Review and lock</button>${missing && `<span class="note">Choose ${missing} first.</span>`}</div>${walletLine()}`);
  };

  const paintKnown = (problem = '') => {
    $('#known').innerHTML = !wallet ? '' : balance === null
      ? `<div class="after">${notice({ title: `How much ${token()} do you have?`, text: problem || 'We show only the promises that your encrypted balance can meet. Your wallet asks for a signature, which costs nothing.', kind: problem ? 'problem' : 'info', html: '<button type="button" class="btn" data-do="show">Show my balance</button>' })}</div>`
      : `<label class="ask"><b>How much will you lock?</b><span class="box"><input name="units" inputmode="decimal" autocomplete="off" value="${lockUnits === null ? '' : amount(lockUnits)}"><span>${esc(token())}</span></span><span id="units-hint"></span></label>`;
  };
  const repaint = (problem) => { paintKnown(problem); paint(); };

  const showMine = async () => {
    Object.assign($('#known .btn'), { disabled: true, textContent: 'Reading your balance' });
    let problem;
    try { await readBalance(); } catch (error) { const { title, text } = explain(error); problem = `${title} ${text}`; }
    if (!form.isConnected) return; // the visitor has left this step
    repaint(problem);
    if (!problem) form.elements.units.focus({ preventScroll: true });
  };
  form.addEventListener('input', ({ target }) => {
    if (target.type === 'radio') keep({ [target.name]: Number(target.value) });
    paint();
  });
  form.addEventListener('click', ({ target }) => {
    const action = target.closest('[data-do]')?.dataset.do;
    if (action === 'all') { form.elements.units.value = amount(balance); paint(); }
    if (action === 'show') showMine();
  });
  form.addEventListener('submit', (event) => { event.preventDefault(); if (lockUnits && draft.level !== null) show(3); });

  // Asked again while the step is open, because our server sees an order or a conversion some seconds late.
  const askOutside = async () => {
    const answer = wallet && await api.range(draft.token.confidential, wallet.address).catch(() => null);
    if (!answer || JSON.stringify(answer.range) === JSON.stringify(outside)) return;
    outside = answer.range;
    if (form.isConnected) paint();
  };

  let asked = null;
  const onChange = async () => {
    repaint();
    if (!wallet || asked === wallet.address) return;
    asked = wallet.address;
    askOutside();
    if (balance !== null) return;
    const { mayRead } = await zama();
    if (await mayRead(draft.token.confidential).catch(() => false) && form.isConnected) showMine();
  };
  const stopWatching = onWallet(() => { if (wallet?.address === asked) paint(); else onChange(); });
  const stopAsking = everySecond((now) => { if (now % 20 === 0) askOutside(); });
  leave = () => { stopWatching(); stopAsking(); };
  onChange();
}

const mark = (path) => `<svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2.5"/></svg>`;
const MARK = { yes: mark('M5 11l4 5 8-10'), no: mark('M4 11h14') };

// ---- 3. Lock ----

const share = () => percent(LEVEL_BPS[draft.level], 10_000);

function review() {
  const range = rangeFor(draft.level), length = words(draft.days * DAY), warning = noticeWords(draft.hours * HOUR);
  const until = Math.floor(Date.now() / 1000) + draft.days * DAY;
  const guess = guessable(range);
  draw(3, `${top(3)}<div class="wrap two make">
<div><h1>Read this before you sign</h1>
<ul class="terms">
<li>You promise to keep at least <b>80% of what you lock</b> until about <b>${time(until)}</b>.</li>
<li>You can take out up to <b>${amount(lockUnits / 5n)} ${esc(token())}</b> (20%) before then. Anything over that will not move.</li>
<li>Leaving early needs a public announcement and a wait of <b>${warning}</b>, and marks this call broken for good.</li>
</ul>
${guess && `<div class="after">${guess}</div>`}
<div id="go"></div>
<div id="run"></div></div>
${aside(3, `<h2>Who sees what</h2>
<dl class="terms"><div><dt>Public</dt><dd>Your wallet, the token, the deadline, at least ${share()}${range.high === null ? '' : `, at most ${percent(range.high, draft.token.supplyUnits, { up: true })}`}</dd></div>
<div><dt>Hidden</dt><dd>${amount(lockUnits)} ${esc(token())}</dd></div></dl>
<p class="note">The contract has no owner. We cannot change these terms, free the tokens early or take them. Zama runs the encryption: while it is paused, you cannot withdraw. <a href="/private#power" target="_blank">Who has power over what</a></p>`)}</div>`);

  const paintGo = () => {
    $('#go').innerHTML = gate(LOCK_GAS) || `<div class="actions"><button type="button" class="btn" id="lock">Lock ${amount(lockUnits)} ${esc(token())} for ${length}</button><a class="link" href="#step-2">Change something</a></div>${walletLine()}`;
    $('#lock')?.addEventListener('click', () => lock());
  };
  paintGo();
  leave = onWallet(() => { if (!$('#run').innerHTML) paintGo(); });
}

/** Locks, or goes on with a lock that was sent before a reload. */
async function lock({ hash, id } = {}) {
  const { token: { confidential }, level, days, hours } = draft, units = lockUnits;
  let encrypted;
  const found = (number) => { id = Number(number); keep({ id }); };
  const prepare = [
    balanceStep(units, token(), readBalance),
    encryptStep(confidential, units, (result) => { encrypted = result; }),
  ];
  const send = txStep({
    place: 'make:lock', hash, kind: 'lock', text: 'Lock on BNB testnet',
    async call() {
      keep({ after: await countCalls() });
      return {
        address: confidential, abi: ABI.confidential, functionName: 'confidentialTransferAndCall',
        args: [ADDR.vault, ...encrypted, encodeAbiParameters([{ type: 'uint8' }, { type: 'uint32' }, { type: 'uint32' }], [level, days * DAY, hours * HOUR])],
      };
    },
    then: ({ logs }) => found(parseEventLogs({ abi: ABI.vault, logs, eventName: 'CallLocked' })[0].args.id),
  });

  const buttons = $('#go');
  if (buttons) buttons.hidden = true;
  try {
    await run($('#run'), [...(hash || id ? [] : prepare), ...(id ? [] : [send]), openingStep(`Zama is checking: at least ${share()}?`, () => id), { text: 'Read the result', work: async () => {} }]);
    show(4);
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    if (id) { location.href = `/c/${id}`; return; } // it is on the chain already, so its own page goes on
    if (!openTx('make:lock')) keep({ after: null });
    show(3);
  }
}

/** Step 3 after a reload: something was sent, so there is nothing to review any more. */
function goOn(sent) {
  draw(3, `${top(3, false)}<div class="wrap make"><h1>Your lock is on its way</h1><p class="lead read">Nothing was lost when the page closed.</p><div id="run" class="read"></div></div>`);
  return lock(sent);
}

// ---- 4. Post on X ----

async function post() {
  const [call, status] = await Promise.all([readCall(draft.id), readStatus(draft.id)]);
  if (status === 'NotOpened' || status === 'TakenBack') { notOpened(); return; }

  const meta = { symbol: draft.token.symbol }, now = Date.now() / 1000, d = describe(call, meta, now);
  draw(4, `<div id="stage" data-status="checking"><div class="field">${top(4, false)}<div class="wrap stage call done">
<div class="say"><p class="lead">Your call is open</p><h1 class="status">${d.lines.join('<br>')}</h1><span class="clock">${bar(d.progress)}</span>
<dl class="facts num">${d.facts.map((fact) => `<div><dt>${fact.label}</dt><dd>${fact.value}</dd><dd class="small">${esc(fact.note)}</dd></div>`).join('')}</dl>
<div class="actions"><a class="btn on" href="#prove">Post it on X</a><a class="btn line" href="/c/${draft.id}">Open the call page</a></div></div>
<div class="grip" id="grip"></div></div></div></div>
<section class="wrap sec two" id="prove"><div><h2>Now prove it is yours</h2><div id="claim"></div></div>
<aside class="stack" id="after"><div class="side stack"><h2>No X account?</h2><p>The call works without one. It then shows your wallet address in place of your name.</p>
<p><a href="/c/${draft.id}" data-do="skip">Skip: show my wallet address instead</a></p>
<p><button type="button" class="link" data-do="over">Make another call</button></p></div></aside></section>`);

  const grip = $('#grip'), stage = $('#stage');
  setHand(grip, 'broken', { label: draft.token.symbol, jump: true });
  requestAnimationFrame(() => {
    stage.dataset.status = d.field;
    paintHeader(d.field);
    setHand(grip, d.pose, { label: draft.token.symbol });
    announce(d.spoken);
  });

  const claimable = { ...call, id: draft.id, symbol: draft.token.symbol };
  mountClaim($('#claim'), claimable, {
    onDone: (changed) => {
      $('#after').innerHTML = `<div class="side stack"><h2>Did you talk about ${esc(token())} earlier?</h2>
<p>Add your first post about it. People then see how long before or after it you locked.</p><div id="first"></div></div>`;
      mountClaim($('#first'), claimable, { first: true, onDone: () => {} });
      $('#claim').insertAdjacentHTML('beforeend', `<div class="actions"><a class="btn" href="/c/${changed.id}" data-do="skip">Open the call page</a></div>`);
    },
  });
  leave = () => paintHeader(null);
}

/** The header takes the colour of the field under it. */
function paintHeader(field) {
  const head = $('.head').closest('.field');
  head.classList.toggle('plain', !field);
  if (field) head.dataset.status = field; else delete head.dataset.status;
}

function notOpened() {
  draw(3, `${top(3, false)}<div class="wrap make stack"><h1>This call did not open</h1>
<p class="lead read">Too little was locked for this promise. The tokens went straight back to your encrypted balance.</p>
<p class="muted read">Everyone can see that this promise was tried and that it did not open.</p>
<div class="actions"><button type="button" class="btn" data-do="over">Set another promise</button><a class="btn line" href="/c/${draft.id}">See the call</a></div></div>`);
  announce('This call did not open. Your tokens are back.');
}

// ---- Between the steps ----

function show(step) {
  if (step === 3 && !lockUnits) step = 2; // the amount is gone after a reload, on purpose
  keep({ step });
  if (location.hash) history.replaceState(null, '', location.pathname);
  [getTokens, setPromise, review, post][step - 1]();
}

addEventListener('hashchange', () => {
  const step = Number(/^#step-([123])$/.exec(location.hash)?.[1]);
  if (step && draft.id === null) show(step);
});
main.addEventListener('click', ({ target }) => {
  const action = target.closest('[data-do]')?.dataset.do;
  if (action === 'skip') localStorage.removeItem(KEY);
  if (action === 'over') startOver();
  if (action === 'show' && target.closest('#balance')) {
    $('#balance').textContent = READING;
    readBalance().then(() => paintBalance(), (error) => { const { title, text } = explain(error); paintBalance(`${title} ${text}`); });
  }
});

/** A lock that was confirmed in the wallet while the page was closed has no hash here, but the chain knows it. */
async function findLostLock() {
  for (let id = await countCalls(); id > draft.after; id--) {
    if ((await readCall(id)).caller === wallet.address) return id;
  }
  return null;
}

async function open() {
  listenForCopy();
  listenForWallet();
  const from = new URLSearchParams(location.search).get('from');
  if (from === 'own' || from === 'desk') keep({ from, step: 1 });
  await restore();
  if (!draft.token) keep({ token: await loadToken(ADDR.token) });

  if (draft.id !== null) return (await readStatus(draft.id)) === 'Checking' ? goOn({ id: draft.id }) : show(4);
  if (draft.after !== null && wallet) {
    const id = await findLostLock(); // first, because a lock that was sped up is on the chain under another hash
    if (id !== null) { closeTx('make:lock'); keep({ id }); return goOn({ id }); }
  }
  const sent = openTx('make:lock');
  if (sent && wallet?.address === sent.wallet) return goOn({ hash: sent.hash });
  return show(Math.min(draft.step, 2));
}

open().catch((error) => {
  main.innerHTML = `<div class="wrap sec">${notice({ ...explain(error), kind: 'problem', html: '<a class="btn" href="/make">Try again</a>' })}</div>`;
});
