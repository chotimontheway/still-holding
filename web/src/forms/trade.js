// The order form of the private desk, for the desk page and for step 1 of Make a call.
import { parseEventLogs } from 'viem';
import { ABI, ADDR } from '../../../shared/chain.js';
import { amount, ceilDiv, esc, parseAmount, price as usd, words } from '../../../shared/format.js';
import { everySecond } from '../ui/dom.js';
import { notice } from '../ui/parts.js';
import { bnb, explain, refusalOf } from '../errors.js';
import { chain, onWallet, wallet } from '../wallet.js';
import { closed, readDesk } from './desk-state.js';
import { gate, walletLine } from './gate.js';
import { READING, Stopped, balanceStep, closeTx, encryptStep, onMoved, openTx, run, txStep, zama } from './run.js';

const ONE = 10n ** 12n;
const ORDER_GAS = 200_000_000_000_000n; // wei, about twice what one order and its permission cost

/**
 * @param {HTMLElement} el
 * @param {{symbol: string, side?: 'buy'|'sell', bothSides?: boolean, place: string,
 *   onDesk?: (desk: object, side: string) => void, onBalance?: () => void}} options
 *   place: where an open transaction is remembered. onDesk: after each reading of the desk. onBalance: after an order.
 * @returns {() => void} call it before the form leaves the page
 */
export function mountTrade(el, { symbol, side = 'buy', bothSides = false, place, onDesk = () => {}, onBalance = () => {} }) {
  const token = `$${symbol}`;
  let desk = null, deskProblem = '', ordersUsed = 0n, balance = null, running = false;

  const choice = (value, text) => `<label><input type="radio" name="side" value="${value}"${side === value ? ' checked' : ''}>${text}</label>`;
  el.innerHTML = `<form novalidate>
${bothSides ? `<div class="opts small" role="radiogroup" aria-label="Buy or sell">${choice('buy', 'Buy')}${choice('sell', 'Sell')}</div>` : ''}
<label class="ask"><b data-part="verb"></b><span class="box"><input name="amount" inputmode="decimal" autocomplete="off"><span data-part="unit"></span></span></label>
<p data-part="hint"></p>
<div class="quote num" data-part="quote"></div>
<div data-part="do"></div><div data-part="run"></div></form>`;
  const form = el.firstElementChild, input = form.elements.amount;
  const part = (name) => form.querySelector(`[data-part="${name}"]`);
  const shown = {};
  /** Writes a part only when it changed, so that a refresh takes no focus away. */
  const put = (name, html) => { if (shown[name] !== html) { shown[name] = html; part(name).innerHTML = html; } };

  const pays = () => (side === 'buy' ? { address: ADDR.cUsdc, unit: 'cUSDC' } : { address: ADDR.cToken, unit: token });
  const getsUnit = () => (side === 'buy' ? token : 'cUSDC');
  const most = () => (side === 'buy' ? (desk.cap * desk.buy.price) / ONE : desk.cap);
  const gets = (units) => (side === 'buy' ? (units * ONE) / desk.buy.price : (units * desk.sell.price) / ONE);
  /** The worst price that is accepted: 2% past the one on the page. */
  const limit = (price) => (side === 'buy' ? ceilDiv(price * 102n, 100n) : (price * 98n) / 100n);

  /** The typed amount and what is wrong with it. */
  function typed() {
    const text = input.value.trim(), units = text ? parseAmount(text) : null, { unit } = pays();
    const wrong = () => {
      if (!text) return '';
      if (units === null) return 'Write the amount like 1,500 or 1.5';
      if (units === 0n) return 'Enter an amount above 0.';
      if (!desk || desk[side].price === null) return '';
      if (units > most()) return `The most for one order is ${amount(most())} ${unit}.`;
      if (gets(units) === 0n) return 'This is too little to trade.';
      if (balance !== null && units > balance) return `You have ${amount(balance)} ${unit}. Enter an amount up to that.`;
      return '';
    };
    return { units, problem: wrong() };
  }

  function paintAmount() {
    const { units, problem } = typed(), { unit } = pays(), hint = part('hint');
    input.setAttribute('aria-invalid', Boolean(problem));
    hint.className = problem ? 'error' : 'note';
    hint.innerHTML = problem ? esc(problem)
      : balance !== null ? `You have ${amount(balance)} ${esc(unit)}. Only you can see this.`
        : wallet ? 'Your balance is hidden. <button type="button" class="link" data-do="show">Show</button>' : '';

    const price = desk?.[side].price;
    put('quote', !price ? '' : `<p class="lead">${units && !problem
      ? `You get about <b>${amount(gets(units), { digits: 2 })} ${esc(getsUnit())}</b>`
      : `Enter an amount to see how much ${esc(getsUnit())} you get.`}</p>
<p class="note">Price ${usd(price)} USDC, checked <span data-part="age"></span> ago. It includes the ${Number(desk.spreadBps) / 100}% desk fee.
Each order also costs ${bnb(desk.fee)} test BNB. The order stops by itself if the price passes ${usd(limit(price))} USDC.</p>`);
    paintAge();
  }

  function paintAge() {
    const age = part('age');
    if (age) age.textContent = words(Math.max(1, Math.floor(Date.now() / 1000) - desk.checkedAt));
  }

  function paint() {
    part('verb').textContent = side === 'buy' ? 'Spend' : 'Sell';
    part('unit').textContent = pays().unit;
    for (const field of form.querySelectorAll('input')) field.disabled = running;
    paintAmount();
    if (running) put('do', '');
    else if (!desk) put('do', deskProblem);
    else {
      put('do', closed(desk, side, symbol, ordersUsed) || gate(desk.fee + ORDER_GAS)
        || `<div class="actions"><button class="btn">${side === 'buy' ? 'Buy' : 'Sell'} ${esc(token)} privately</button></div>${walletLine()}`);
    }
  }

  async function refresh() {
    try {
      const today = BigInt(Math.floor(Date.now() / 86_400_000));
      [desk, ordersUsed] = await Promise.all([
        readDesk(),
        wallet ? chain.readContract({ address: ADDR.desk, abi: ABI.desk, functionName: 'ordersOn', args: [wallet.address, today] }) : 0n,
      ]);
      onDesk(desk, side);
    } catch (error) {
      deskProblem = notice({ ...explain(error), kind: 'problem', html: '<button type="button" class="btn line small" data-do="refresh">Try again</button>' });
    }
    if (!running) paint();
  }

  /** Decrypts what this side pays with. The wallet asks for a signature the first time. */
  async function readBalance() {
    const { address } = pays(), { askToRead, balanceOf } = await zama();
    await askToRead(ADDR.cToken);
    const units = await balanceOf(address);
    if (pays().address === address) balance = units; // or the visitor has switched between buy and sell
    return units;
  }

  async function showBalance() {
    part('hint').textContent = READING;
    try {
      await readBalance();
      paintAmount();
    } catch (error) {
      const { title, text } = explain(error);
      paintAmount();
      part('hint').insertAdjacentHTML('beforeend', ` <b class="error">${esc(`${title} ${text}`)}</b>`);
    }
  }

  /** Reads what an order did. The chain looks the same for a refused order, so only this wallet can tell. */
  async function outcome(receipt) {
    const { askToRead, read } = await zama();
    const [{ eventName, args }] = parseEventLogs({ abi: ABI.desk, logs: receipt.logs, eventName: ['Bought', 'Sold'] });
    await askToRead(ADDR.cToken);
    const bought = eventName === 'Bought';
    const [gave, got] = bought
      ? await Promise.all([read(ADDR.cUsdc, args.paid), read(ADDR.cToken, args.received)])
      : await Promise.all([read(ADDR.cToken, args.sold), read(ADDR.cUsdc, args.received)]);
    if (got === 0n) {
      return notice({ title: 'Nothing was traded.', text: `The order was above the limit for one order or above your balance, so your ${bought ? 'cUSDC' : token} stayed with you. Only you can see this message.` });
    }
    return notice({ kind: 'done', title: 'Order done.', text: `You ${bought ? 'bought' : 'sold'} ${amount(bought ? got : gave)} ${token} for ${amount(bought ? gave : got)} cUSDC. Only you can see this message.` });
  }

  /** Sends an order, or picks up the one that was sent before a reload: `hash`. */
  async function order(hash) {
    const { units } = typed(), { address, unit } = pays();
    let price = desk?.[side].price, encrypted, receipt, result;

    const prepare = [
      balanceStep(units, unit, readBalance),
      encryptStep(ADDR.desk, units, (result) => { encrypted = result; }),
      {
        text: `Let the desk take ${unit} for 1 hour`,
        async work(tell) {
          const allowed = await chain.readContract({ address, abi: ABI.confidential, functionName: 'isOperator', args: [wallet.address, ADDR.desk] });
          if (allowed) return;
          const { timestamp } = await chain.getBlock();
          await txStep({ place, kind: 'operator', call: () => ({ address, abi: ABI.confidential, functionName: 'setOperator', args: [ADDR.desk, Number(timestamp) + 3600] }) }).work(tell);
        },
      },
    ];
    const send = txStep({
      place, hash, kind: 'order', keep: true, text: hash ? 'Your last order' : `${side === 'buy' ? 'Buy' : 'Sell'} ${token}`,
      call: () => ({ address: ADDR.desk, abi: ABI.desk, functionName: side, args: [...encrypted, limit(price)], value: desk.fee }),
      then: (mined) => { receipt = mined; },
    });
    const trade = {
      text: send.text,
      async work(tell) {
        try {
          await send.work(tell);
        } catch (error) {
          const refusal = refusalOf(error);
          if (refusal?.errorName === 'PricePassedLimit') [price] = refusal.args; // trying again means this price
          throw error;
        }
      },
    };
    const finish = { text: 'Read the result on your device', sent: true, async work() { result = await outcome(receipt); closeTx(place); } };

    running = true;
    paint();
    try {
      await run(part('run'), [...(hash ? [] : prepare), trade, finish]);
      part('run').innerHTML = `<div class="after">${result}</div>`;
      input.value = '';
      await readBalance().catch(() => { balance = null; });
      onBalance();
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
    } finally {
      running = false;
      refresh();
    }
  }

  form.addEventListener('input', ({ target }) => {
    if (target.name === 'side') { side = target.value; balance = null; input.value = ''; part('run').innerHTML = ''; if (desk) onDesk(desk, side); paint(); }
    else paintAmount();
  });
  form.addEventListener('click', ({ target }) => {
    const action = target.closest('[data-do]')?.dataset.do;
    if (action === 'show') showBalance();
    if (action === 'refresh') refresh();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const { units, problem } = typed();
    if (running) return;
    if (!units || problem) {
      part('hint').className = 'error';
      part('hint').textContent = problem || 'Enter an amount first.';
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      return;
    }
    order();
  });

  let resumed = false, counted = wallet?.address;
  const stopWatching = onWallet((now) => {
    if (running) return;
    paint();
    if (now?.address !== counted) { counted = now?.address; refresh(); } // the orders of today belong to one wallet
    const open = openTx(place);
    if (now && !resumed && open?.kind === 'order' && open.wallet === now.address) { resumed = true; refresh().then(() => order(open.hash)); }
  });
  const stopMoved = onMoved(() => {
    const known = balance !== null;
    balance = null;
    if (!running && known) showBalance();
  });
  paint();
  refresh();
  const stopClock = everySecond((now) => { paintAge(); if (now % 20 === 0 && !running) refresh(); });
  return () => { stopWatching(); stopMoved(); stopClock(); };
}
