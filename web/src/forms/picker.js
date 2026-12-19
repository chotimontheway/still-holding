// Chooses the token to lock: by name from our list, or by address straight from the chain.
import { isAddress, zeroAddress } from 'viem';
import { ABI, ADDR } from '../../../shared/chain.js';
import { esc } from '../../../shared/format.js';
import { api } from '../ui/api.js';
import { notice } from '../ui/parts.js';
import { Problem, explain } from '../errors.js';
import { chain, onWallet } from '../wallet.js';
import { gate, walletLine } from './gate.js';
import { Stopped, run, txStep } from './run.js';

const CREATE_GAS = 500_000_000_000_000n;

/**
 * A token from the chain. `confidential` is null when nobody has made its encrypted version yet.
 * @returns {Promise<{address: string, confidential: string|null, name: string, symbol: string, supplyUnits: string|null}>}
 */
export async function loadToken(address) {
  const erc20 = { address, abi: ABI.erc20 }, factory = { address: ADDR.factory, abi: ABI.factory };
  const [name, symbol, confidential] = await Promise.all([
    chain.readContract({ ...erc20, functionName: 'name' }), chain.readContract({ ...erc20, functionName: 'symbol' }),
    chain.readContract({ ...factory, functionName: 'confidentialOf', args: [address] }),
  ]).catch((error) => { throw explain(error).kind === 'chain' ? error : new Problem('We cannot read a token at this address on BNB testnet.'); });
  if (confidential === zeroAddress) return { address, confidential: null, name, symbol, supplyUnits: null };
  const { supplyUnits } = await chain.readContract({ ...factory, functionName: 'infoOf', args: [confidential] });
  return { address, confidential, name, symbol, supplyUnits: String(supplyUnits) };
}

/**
 * @param {HTMLElement} el
 * @param {{token: object, onPick: (token: object) => void}} options
 * @returns {() => void} call it before the picker leaves the page
 */
export function mountPicker(el, { token, onPick }) {
  let stop = () => {};

  function chosen() {
    stop();
    el.innerHTML = `<div class="ask"><b>Token</b><div class="box picked"><span class="any">$${esc(token.symbol)}, ${esc(token.name)}<small>${esc(token.address)}</small></span><button type="button" class="link">Change</button></div></div>`;
    el.querySelector('button').addEventListener('click', search);
  }

  const pick = ({ address, confidential, name, symbol, supplyUnits }) => {
    token = { address, confidential, name, symbol, supplyUnits: String(supplyUnits) };
    chosen();
    onPick(token);
  };

  function search() {
    el.innerHTML = `<form novalidate><label class="ask"><b>Token</b><span class="box"><input name="query" autocomplete="off" spellcheck="false" placeholder="Name or address"><button type="button" class="link">Cancel</button></span></label></form><div class="found"></div>`;
    const form = el.querySelector('form'), input = form.elements.query, found = el.querySelector('.found');
    let newest = 0, timer;

    const list = (tokens) => {
      found.innerHTML = tokens.length
        ? `<ul class="picks">${tokens.map((t, i) => `<li><button type="button" value="${i}"><b>$${esc(t.symbol)}, ${esc(t.name)}</b><small class="any">${esc(t.address)}</small></button></li>`).join('')}</ul>`
        : '<p class="note">No token with this name here. Paste its full address instead.</p>';
      for (const button of found.querySelectorAll('button')) button.addEventListener('click', () => pick(tokens[button.value]));
    };

    const look = async () => {
      const query = input.value.trim(), mine = ++newest;
      try {
        if (isAddress(query)) {
          const loaded = await loadToken(query);
          if (mine !== newest) return;
          if (loaded.confidential) list([loaded]); else offerCreate(loaded, found);
          return;
        }
        const { tokens } = await api.tokens(query);
        if (mine === newest) list(tokens.filter((t) => t.confidential));
      } catch (error) {
        const { title, text } = explain(error);
        if (mine === newest) found.innerHTML = `<p class="error">${esc(`${title} ${text}`)}${isAddress(query) ? '' : ' You can paste the address of a token.'}</p>`;
      }
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(look, 250); });
    form.addEventListener('submit', (event) => { event.preventDefault(); look(); });
    form.querySelector('button').addEventListener('click', chosen);
    input.focus();
    look();
  }

  /** Any standard OpenFour token can get an encrypted version, from anybody, once. */
  function offerCreate(loaded, found) {
    const paint = () => {
      found.innerHTML = `<div class="after">${notice({ title: `$${loaded.symbol} has no encrypted version yet.`, text: 'Anybody can make it, once, for all holders. Then it can be locked here.' })}</div>
<div data-part="do">${gate(CREATE_GAS) || `<div class="actions"><button type="button" class="btn">Make encrypted $${esc(loaded.symbol)}</button></div>${walletLine()}`}</div><div data-part="run"></div>`;
      found.querySelector('.btn:not([data-wallet])')?.addEventListener('click', create);
    };
    const create = async () => {
      stop();
      found.querySelector('[data-part="do"]').hidden = true;
      try {
        await run(found.querySelector('[data-part="run"]'), [txStep({
          place: 'make:create', kind: 'create', text: `Make encrypted $${loaded.symbol}`,
          call: () => ({ address: ADDR.factory, abi: ABI.factory, functionName: 'create', args: [loaded.address] }),
        })]);
        pick(await loadToken(loaded.address));
      } catch (error) {
        if (!(error instanceof Stopped)) throw error;
        paint();
      }
    };
    stop();
    stop = onWallet(paint);
    paint();
  }

  chosen();
  return () => stop();
}
