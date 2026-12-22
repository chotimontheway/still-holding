// What stands between a visitor and a transaction: no wallet, the wrong network, no test BNB. Plus the wallet chooser.
import { CHAIN_ID, CHAIN_NAME } from '../../../shared/chain.js';
import { esc } from '../../../shared/format.js';
import { announce } from '../ui/dom.js';
import { addressText, copyButton, notice } from '../ui/parts.js';
import { openSheet } from '../sheet.js';
import { bnb, explain } from '../errors.js';
import { connect, networkName, refreshBalance, switchNetwork, wallet, wallets } from '../wallet.js';

export const FAUCET = 'https://www.bnbchain.org/en/testnet-faucet';
export const FAUCET_RULE = 'The faucet gives it only to a wallet that has 0.002 real BNB on BNB Smart Chain.';
export const OTHER_WAYS = 'https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/';
export const faucetLink = `<a class="btn line small" href="${FAUCET}" target="_blank" rel="noopener">Get test BNB</a>`;

/**
 * A notice with the one thing to do first, or '' when the visitor is ready. Goes where the main button would be.
 * @param {bigint} need wei for the fees of what comes next
 */
export function gate(need) {
  if (!wallet) {
    return notice({ title: 'You need a wallet for this.', text: 'Looking at calls does not need one.', html: '<button type="button" class="btn" data-wallet="choose">Choose a wallet</button>' });
  }
  if (wallet.chainId !== CHAIN_ID) {
    return notice({ kind: 'problem', title: `Your wallet is on ${networkName(wallet.chainId)}.`, text: `Still Holding runs on ${CHAIN_NAME}.`, html: '<button type="button" class="btn" data-wallet="switch">Switch network</button>' });
  }
  if (wallet.balance !== null && wallet.balance < need) {
    return notice({
      kind: 'problem', title: 'Not enough test BNB.',
      text: `You need about ${bnb(need, { up: true })} test BNB for fees and have ${bnb(wallet.balance)}. Test BNB is free. ${FAUCET_RULE}`,
      html: `${faucetLink}<a class="link" href="${OTHER_WAYS}" target="_blank" rel="noopener">Other ways, in the BNB Chain docs</a><button type="button" class="link" data-wallet="recheck">I have it now, check again</button>`,
    });
  }
  return '';
}

/** Which wallet is in use, with a way to change it. */
export const walletLine = () => (wallet
  ? `<p class="note any walletline">Your wallet: ${addressText(wallet.address)} <button type="button" class="link" data-wallet="choose">Change<span class="sr"> wallet</span></button></p>`
  : '');

const icon = (source) => (/^data:image\//.test(source) ? `<img src="${esc(source)}" alt="" width="28" height="28">` : '');

/** No wallet here. On a phone wallets are apps with their own browser, so the page has to move there. */
function noWallet() {
  if (!matchMedia('(pointer: coarse)').matches) {
    return `<p>We found no wallet in this browser. Install one, then reload this page.</p>
<div class="actions"><a class="btn" href="https://metamask.io/download" target="_blank" rel="noopener">Get MetaMask</a><button type="button" class="btn line" data-close>Close</button></div>`;
  }
  return `<p>On a phone, open this page in the browser inside your wallet app.</p>
<div class="actions"><a class="btn" href="https://link.metamask.io/dapp/${esc(location.host + location.pathname + location.search)}">Open in MetaMask</a></div>
<p>Another wallet? ${copyButton(location.href, 'the link to this page')} the link and paste it there.</p>
<p><button type="button" class="link" data-close>Close</button></p>`;
}

function choose() {
  const list = wallets();
  if (!list.length) { openSheet({ title: 'Choose a wallet', html: noWallet() }); return; }
  const sheet = openSheet({
    title: 'Choose a wallet',
    html: `<ul class="wallets">${list.map(({ info }, i) => `<li><button type="button" class="btn line" value="${i}">${icon(info.icon)}${esc(info.name)}</button></li>`).join('')}</ul>
${wallet ? '<p class="note">To use another account of the same wallet, switch it inside your wallet and connect it to this site.</p>' : ''}
<p class="error" role="alert"></p>
<div class="actions"><button type="button" class="link" data-close>Close</button></div>`,
  });
  const problem = sheet.querySelector('.error');
  sheet.querySelector('.wallets').addEventListener('click', async ({ target }) => {
    const button = target.closest('button');
    if (!button) return;
    problem.textContent = '';
    button.disabled = true;
    try {
      await connect(list[button.value]);
      sheet.close();
      announce('Wallet connected.');
    } catch (error) {
      const { title, text } = explain(error);
      problem.textContent = `${title} ${text}`.trim();
      button.disabled = false;
    }
  });
}

const ACTIONS = { choose, switch: switchNetwork, recheck: refreshBalance };

/** Makes every `data-wallet` button work, also the ones that appear later. Call it once per page. */
export function listenForWallet() {
  document.addEventListener('click', async ({ target }) => {
    const button = target.closest('[data-wallet]');
    if (!button) return;
    button.disabled = true;
    try {
      await ACTIONS[button.dataset.wallet]();
    } catch (error) {
      const { title, text } = explain(error);
      const line = button.parentElement.querySelector('.error') ?? button.parentElement.appendChild(Object.assign(document.createElement('p'), { className: 'error' }));
      line.textContent = `${title} ${text}`.trim();
    } finally {
      button.disabled = false;
    }
  });
}
