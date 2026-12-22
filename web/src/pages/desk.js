// Private desk: buy and sell with encrypted amounts, and convert between public and encrypted tokens.
import book from '../../../deployments/97.json' with { type: 'json' };
import { amount, percent, price as usd } from '../../../shared/format.js';
import { $, listenForCopy } from '../ui/dom.js';
import { mountConvert, plain, usdc } from '../forms/convert.js';
import { listenForWallet } from '../forms/gate.js';
import { openTx } from '../forms/run.js';
import { mountTrade } from '../forms/trade.js';
import { restore } from '../wallet.js';

const { symbol, address } = book.token; // this desk trades one token
const token = plain({ symbol, address, confidential: book.cToken.address });

/** The facts on top. Green only while the desk really trades on this side. */
function showLimits(desk, side) {
  const { price, left } = desk[side], open = price !== null && left !== 0n;
  const facts = [
    [side === 'buy' ? 'You buy at' : 'You sell at', price === null ? 'Paused' : usd(price), `USDC for one $${symbol}, with the desk fee`],
    ['Most per order', percent(desk.cap, desk.supply), `of supply, ${amount(desk.cap)} $${symbol}. Everyone knows this limit.`],
    [`${side === 'buy' ? 'Buy' : 'Sell'} orders left`, left ?? 'Not known', `Until the desk gets new stock. ${desk.perWallet} orders a day for one wallet.`],
  ];
  $('#band').dataset.status = open ? 'holding' : 'checking';
  $('#limits').innerHTML = facts.map(([name, value, note]) => `<div><dt>${name}</dt><dd>${value}</dd><dd class="small">${note}</dd></div>`).join('');
}

const WAYS = {
  usdc: { asset: usdc, place: 'desk:usdc', note: 'Convert clearly more than you plan to spend. This number is an upper limit that people can use.' },
  'usdc-back': { asset: usdc, back: true, place: 'desk:usdc-back', note: 'Everyone will see this number. They can subtract it from what you converted before and so learn how much you spent. After a sale, it tells them how much you sold, because the desk price is public. If those tokens came out of a running call, five times that is about what you locked.' },
  'token-back': {
    asset: token, back: true, place: 'desk:token-back',
    note: 'Everyone will see this number. They can subtract it from what you converted before and so learn how much you locked. If the tokens came out of a running call, they can multiply it by five. Selling at the desk hides it only while you keep the USDC encrypted.',
  },
};

let closeForm = () => {};
function showForm(way) {
  closeForm();
  closeForm = mountConvert($('#form'), WAYS[way]);
}

listenForCopy();
listenForWallet();
await restore();
mountTrade($('#trade'), {
  symbol, bothSides: true, place: 'desk:order', onDesk: showLimits,
  side: new URLSearchParams(location.search).get('side') === 'sell' ? 'sell' : 'buy',
});

// A conversion back that was cut off by a reload goes on by itself.
const open = Object.keys(WAYS).find((way) => openTx(WAYS[way].place)) ?? 'usdc';
$(`#way [value="${open}"]`).checked = true;
showForm(open);
$('#way').addEventListener('change', ({ target }) => showForm(target.value));
