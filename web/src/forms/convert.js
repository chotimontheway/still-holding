// Turns a public token into its encrypted version, or back. The amount is public in both directions, and the form says so.
import { parseEventLogs } from 'viem';
import { ABI, ADDR } from '../../../shared/chain.js';
import { amount, esc, parseAmount } from '../../../shared/format.js';
import { notice } from '../ui/parts.js';
import { explain, refusalOf } from '../errors.js';
import { chain, onWallet, wallet } from '../wallet.js';
import { gate, walletLine } from './gate.js';
import { READING, Stopped, balanceStep, closeTx, encryptStep, onMoved, openTx, run, txStep, zama } from './run.js';

const GAS = 150_000_000_000_000n; // wei for the two or three small transactions
const TEST_USDC = 1_000_000_000n; // 1,000 USDC from its open test faucet

/** The two things that can be converted. `rate`: raw public units in one encrypted unit. */
export const usdc = { symbol: 'USDC', hidden: 'cUSDC', address: ADDR.usdc, confidential: ADDR.cUsdc, rate: 1n };
export const plain = (token) => ({ symbol: `$${token.symbol}`, hidden: `encrypted $${token.symbol}`, address: token.address, confidential: token.confidential, rate: 10n ** 12n });

/**
 * @param {HTMLElement} el
 * @param {{asset: object, back?: boolean, note: string, place: string, onBalance?: () => void}} options
 *   back: from encrypted to public. note: what the visitor should know about this public number.
 * @returns {() => void} call it before the form leaves the page
 */
export function mountConvert(el, { asset, back = false, note, place, onBalance = () => {} }) {
  const from = back ? asset.hidden : asset.symbol;
  let have = null, running = false, shown = '';

  el.innerHTML = `<form novalidate>
<label class="ask"><b>Amount to convert</b><span class="box"><input name="amount" inputmode="decimal" autocomplete="off"><span>${esc(from)}</span></span></label>
<p data-part="hint"></p><p class="note">${esc(note)}</p>
<div data-part="do"></div><div data-part="run"></div></form>`;
  const form = el.firstElementChild, input = form.elements.amount;
  const part = (name) => form.querySelector(`[data-part="${name}"]`);

  function typed() {
    const text = input.value.trim(), units = text ? parseAmount(text) : null;
    let problem = '';
    if (text && units === null) problem = 'Write the amount like 1,500 or 1.5';
    else if (units === 0n) problem = 'Enter an amount above 0.';
    else if (units !== null && have !== null && units > have) problem = `You have ${amount(have)} ${from}. Enter an amount up to that.`;
    return { units, problem };
  }

  function paint() {
    const { units, problem } = typed(), all = '<button type="button" class="link" data-do="all">Use all</button>';
    input.setAttribute('aria-invalid', Boolean(problem));
    input.disabled = running;
    part('hint').className = problem ? 'error' : 'note';
    part('hint').innerHTML = problem ? esc(problem)
      : !wallet ? ''
        : have !== null ? `You have ${amount(have)} ${esc(from)}. ${have ? all : ''}`
          : back ? 'Your balance is hidden. <button type="button" class="link" data-do="show">Show</button>' : '';

    const label = units && !problem ? `Convert ${amount(units)} ${from}` : `Convert ${from}`;
    const mint = !back && asset === usdc && have !== null && have < TEST_USDC;
    const html = running ? '' : gate(GAS) || `<div class="actions"><button class="btn">${esc(label)}</button>
${mint ? '<button type="button" class="btn line" data-do="mint">Get 1,000 test USDC</button>' : ''}</div>${walletLine()}`;
    if (html !== shown) part('do').innerHTML = shown = html;
  }

  async function readHave() {
    if (!wallet) return null;
    if (!back) {
      return (have = (await chain.readContract({ address: asset.address, abi: ABI.erc20, functionName: 'balanceOf', args: [wallet.address] })) / asset.rate);
    }
    const { askToRead, balanceOf } = await zama();
    await askToRead(asset === usdc ? ADDR.cToken : asset.confidential);
    return (have = await balanceOf(asset.confidential));
  }

  async function act(steps, done) {
    running = true;
    paint();
    try {
      await run(part('run'), steps);
      part('run').innerHTML = `<div class="after">${notice({ kind: 'done', text: done() })}</div>`;
      input.value = '';
      onBalance();
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
    } finally {
      running = false;
      await readHave().catch(() => {});
      paint();
    }
  }

  const mint = () => act([txStep({
    place, kind: 'mint', text: 'Get 1,000 test USDC',
    call: () => ({ address: asset.address, abi: ABI.erc20, functionName: 'mint', args: [wallet.address, TEST_USDC] }),
  })], () => '1,000 test USDC is in your wallet. Now convert it.');

  const wrap = (hash) => ({
    place, hash, kind: 'wrap', text: hash ? 'Your last conversion' : `Convert to ${asset.hidden}`,
    call: () => ({ address: asset.confidential, abi: ABI.confidential, functionName: 'wrap', args: [wallet.address, typed().units * asset.rate] }),
  });
  const wentUp = () => `Done. Your ${asset.hidden} balance went up.`;

  function toEncrypted() {
    const raw = typed().units * asset.rate;
    return act([
      {
        text: `Allow the conversion of ${amount(typed().units)} ${asset.symbol}`,
        async work(tell) {
          const allowed = await chain.readContract({ address: asset.address, abi: ABI.erc20, functionName: 'allowance', args: [wallet.address, asset.confidential] });
          if (allowed >= raw) return;
          await txStep({ place, kind: 'approve', call: () => ({ address: asset.address, abi: ABI.erc20, functionName: 'approve', args: [asset.confidential, raw] }) }).work(tell);
        },
      },
      txStep(wrap()),
    ], wentUp);
  }

  /** Back to public: burn the encrypted amount, let Zama decrypt it for everybody, then collect the tokens. */
  function toPublic(hash) {
    const units = typed().units;
    let encrypted, request, answer;
    const prepare = [
      balanceStep(units, from, readHave),
      encryptStep(asset.confidential, units, (result) => { encrypted = result; }),
    ];
    return act([
      ...(hash ? [] : prepare),
      txStep({
        place, hash, kind: 'unwrap', keep: true, text: `Give back the ${asset.hidden}`,
        call: () => ({ address: asset.confidential, abi: ABI.confidential, functionName: 'unwrap', args: [wallet.address, wallet.address, ...encrypted] }),
        then: ({ logs }) => { [{ args: { unwrapRequestId: request } }] = parseEventLogs({ abi: ABI.confidential, logs, eventName: 'UnwrapRequested' }); },
      }),
      { text: 'Zama makes the amount public', sent: true, async work() { answer = await (await zama()).publicAnswer(request); } },
      {
        text: `Collect your ${asset.symbol}`,
        async work(tell) {
          const collect = txStep({
            place: `${place}:collect`, kind: 'collect',
            call: () => ({ address: asset.confidential, abi: ABI.confidential, functionName: 'finalizeUnwrap', args: [request, answer.value, answer.proof] }),
          });
          // Anybody may collect for us, also this page in another tab, so it can be done already.
          await collect.work(tell).catch((error) => { if (refusalOf(error)?.errorName !== 'InvalidUnwrapRequest') throw error; });
          closeTx(place);
        },
      },
    ], () => `Done. ${amount(answer.value)} ${asset.symbol} is in your wallet, in public.`);
  }

  async function show() {
    part('hint').textContent = READING;
    try {
      await readHave();
      paint();
    } catch (error) {
      const { title, text } = explain(error);
      part('hint').className = 'error';
      part('hint').innerHTML = `${esc(`${title} ${text}`)} <button type="button" class="link" data-do="show">Show my balance</button>`;
    }
  }

  form.addEventListener('input', paint);
  form.addEventListener('click', ({ target }) => {
    const action = target.closest('[data-do]')?.dataset.do;
    if (action === 'all') { input.value = amount(have); paint(); }
    if (action === 'show') show();
    if (action === 'mint') mint();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const { units, problem } = typed();
    if (running) return;
    if (units && !problem) { (back ? toPublic : toEncrypted)(); return; }
    part('hint').className = 'error';
    part('hint').textContent = problem || 'Enter an amount first.';
    input.focus();
  });

  let address = null;
  const start = async () => {
    paint();
    if (running || !wallet || wallet.address === address) return;
    address = wallet.address;
    const open = openTx(place);
    if (open?.wallet === address && open.kind === (back ? 'unwrap' : 'wrap')) {
      if (back) toPublic(open.hash); else act([txStep(wrap(open.hash))], wentUp);
    } else if (!back) {
      await readHave().catch(() => {});
      paint();
    }
  };
  const stopMoved = onMoved(() => {
    const known = have !== null;
    have = null;
    if (!running && known) show();
  });
  start();
  const stopWatching = onWallet(start);
  return () => { stopWatching(); stopMoved(); };
}
