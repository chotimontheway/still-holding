// Runs the steps of one wallet action, one line each, and remembers a sent transaction so that a reload loses nothing.
import { amount } from '../../../shared/format.js';
import { announce, keyOf } from '../ui/dom.js';
import { notice, taskList } from '../ui/parts.js';
import { Problem, explain } from '../errors.js';
import { ask, chain, mined, switchNetwork, wallet } from '../wallet.js';
import { faucetLink } from './gate.js';

/** The visitor stopped after a problem. Nothing is left running. */
export class Stopped extends Error {}

const AGAIN = { network: 'Switch network and try again', PricePassedLimit: 'Try at the new price', slow: 'Open it myself' };

/**
 * @param {HTMLElement} el where the lines go
 * @param {{text: string, work: (tell: (line: {note?: string, tx?: string}) => void) => Promise<void>, sent?: boolean}[]} steps
 *   sent: the step only reads the result of an earlier transaction, so a problem here means that nothing is lost
 * @returns {Promise<void>} when all steps are done. Rejects with Stopped when the visitor gives up after a problem.
 */
export async function run(el, steps) {
  const lines = steps.map(({ text }) => ({ text, state: 'next' }));
  const paint = (after = '') => { el.innerHTML = taskList(lines) + after; };

  let repair = async () => {};
  for (let i = 0; i < steps.length;) {
    const { text, work, sent } = steps[i];
    lines[i] = { text, state: 'now' };
    paint();
    announce(text);
    try {
      await repair();
      repair = async () => {};
      await work((more) => { Object.assign(lines[i], more); paint(); if (more.note) announce(more.note); });
      Object.assign(lines[i], { state: 'done', note: '' });
      i++;
    } catch (error) {
      const problem = explain(error, { sent: sent || Boolean(lines[i].tx) });
      Object.assign(lines[i], { state: 'failed', note: '' });
      const choice = await askWhatNext(el, (html) => paint(html), problem, error.isOver);
      if (choice === 'stop') { error.onStop?.(); el.innerHTML = ''; throw new Stopped(); }
      if (problem.kind === 'network') repair = switchNetwork;
    }
  }
  paint();
}

/** Shows a problem with its next step. Resolves to 'again' or 'stop'. isOver: there is nothing to try again. */
function askWhatNext(el, paint, { title, text, kind }, isOver) {
  paint(`<div class="after">${notice({
    kind: 'problem', title, text,
    html: isOver ? '<button type="button" class="btn small" data-next="stop">Go on</button>' : `<button type="button" class="btn small" data-next="again">${AGAIN[kind] ?? 'Try again'}</button>${kind === 'gas' ? faucetLink : ''}<button type="button" class="link" data-next="stop">Stop here</button>`,
  })}</div>`);
  announce(`${title} ${text}`);
  return new Promise((done) => {
    for (const button of el.querySelectorAll('[data-next]')) button.addEventListener('click', () => done(button.dataset.next), { once: true });
  });
}

// ---- steps that several actions share ----

/** Zama's code is heavy, so it loads when something is encrypted or read. */
export const zama = () => import('../zama.js');

export const READING = 'Reading your balance. Your wallet may ask for a signature, which costs nothing.';

/** Looks first, so that nothing is sent that cannot work. `read` decrypts the balance. */
export const balanceStep = (units, unit, read) => ({
  text: 'Check your balance on this device',
  async work(tell) {
    tell({ note: 'Your wallet may ask for a signature, so that this page can read your own balance. It costs nothing.' });
    const balance = await read();
    if (units > balance) throw new Problem(`You have ${amount(balance)} ${unit}, less than this needs. Nothing was sent.`, { title: 'Not enough encrypted balance.' });
  },
});

/** Encrypts an amount for one contract. `then` gets the handle and the proof that the contract wants. */
export const encryptStep = (contract, units, then) => ({
  text: 'Encrypt the amount on your device',
  async work(tell) {
    tell({ note: 'This usually takes 5 to 25 seconds, the first time up to a minute. Keep this tab open.' });
    then(await (await zama()).encrypt(contract, units));
  },
});

// ---- transactions that outlive the tab ----

const movedListeners = new Set();
/** Calls `fn` after each transaction of this page, because a balance on it may be old now. Returns a function that stops it. */
export function onMoved(fn) {
  movedListeners.add(fn);
  return () => movedListeners.delete(fn);
}

const txKey = (place) => keyOf(`sh-tx:${place}`);

/** The transaction that was still open when this page was closed, or null: { kind, hash, wallet, ... }. Never an amount. */
export const openTx = (place) => JSON.parse(localStorage.getItem(txKey(place)) ?? 'null');
export const closeTx = (place) => localStorage.removeItem(txKey(place));

/** After a wait without a receipt: does the node not know this transaction at all? Then it was dropped, or sent again under another hash. */
const isLost = (error, hash) => error.name === 'WaitForTransactionReceiptTimeoutError'
  && chain.getTransaction({ hash }).then(() => false, ({ name }) => name === 'TransactionNotFoundError');

/**
 * A step that sends one transaction and waits for it. Trying again after the wallet has sent it only waits again.
 * @param {object} options
 * @param {string} options.text the line
 * @param {() => object|Promise<object>} [options.call] what to send, see `ask` in wallet.js
 * @param {string} options.place the page it belongs to, for `openTx`
 * @param {string} options.kind what it does, for `openTx`
 * @param {string} [options.hash] set when it was sent before a reload
 * @param {boolean} [options.keep] leave it open for a later step, which calls `closeTx`
 * @param {(receipt: object) => void|Promise<void>} [options.then]
 */
export function txStep({ text, call, place, kind, hash, keep = false, then = () => {} }) {
  const isResumed = Boolean(hash); // then nobody knows what to send again: the amount was never saved
  const save = () => localStorage.setItem(txKey(place), JSON.stringify({ kind, hash, wallet: wallet.address }));
  return {
    text,
    async work(tell) {
      if (!hash) {
        tell({ note: 'Waiting for your wallet. Open it and confirm.' });
        hash = await ask(await call());
        save();
      }
      tell({ note: 'Sent. Waiting for BNB testnet.', tx: hash });
      let receipt;
      try {
        receipt = await mined(hash);
      } catch (error) {
        if (error.kind === 'reverted') { hash = undefined; error.isOver = isResumed; closeTx(place); }
        // Whoever stops now would wait in vain at the next visit. A lock stays, because make.js can still find it on the chain.
        else if (place !== 'make:lock' && await isLost(error, hash)) error.onStop = () => closeTx(place);
        throw error;
      }
      if (receipt.transactionHash !== hash) { hash = receipt.transactionHash; tell({ tx: hash }); } // sped up in the wallet
      if (keep) save(); else closeTx(place);
      for (const fn of movedListeners) fn();
      await then(receipt);
    },
  };
}
