// The private desk on the real network: buy with encrypted USDC, try to buy too much, sell a little back.
import { maxUint256 } from 'viem';
import { ABI } from '../../shared/chain.js';
import { pub, book, send, read, artifact, logsOf, assert, zama, USDC, CUSDC } from '../lib.mjs';
const b = book(), D = artifact('PrivateDesk').abi, C = artifact('ConfidentialToken').abi, usd = 10n ** 6n;
const z = await zama('CALLER'), me = z.w.account.address, desk = b.desk.address;
const bal = async (t) => { const h = await read(t, C, 'confidentialBalanceOf', [me]); return BigInt(h) === 0n ? 0n : z.decrypt(t, h); };
const price = await read(desk, D, 'buyPriceE12'), fee = await read(desk, D, 'orderFee');
console.log('buy price E12', price, 'most per order', await read(desk, D, 'maxUsdcPerOrder', [price]), 'raw cUSDC');

if ((await bal(CUSDC)) < 100n * usd) {
  await send(z.w, USDC, ABI.erc20, 'mint', [me, 1000n * usd]);
  await send(z.w, USDC, ABI.erc20, 'approve', [CUSDC, maxUint256]);
  await send(z.w, CUSDC, C, 'wrap', [me, 1000n * usd]);
}
const until = Number((await pub.getBlock()).timestamp) + 3600;
await send(z.w, CUSDC, C, 'setOperator', [desk, until]); await send(z.w, b.cToken.address, C, 'setOperator', [desk, until]);

async function order(side, amount) {
  const [h, p] = await z.encrypt(desk, amount), limit = side === 'buy' ? price * 102n / 100n : 1n;
  const before = [await bal(CUSDC), await bal(b.cToken.address)];
  const r = await send(z.w, desk, D, side, [h, p, limit], fee);
  const after = [await bal(CUSDC), await bal(b.cToken.address)];
  return { usdc: after[0] - before[0], token: after[1] - before[1], gas: Number(r.gasUsed), at: logsOf(D, r, side === 'buy' ? 'Bought' : 'Sold')[0].args.priceE12 };
}
const spend = 10n * usd, bought = await order('buy', spend); console.log(bought);
assert(bought.usdc === -spend, 'exactly 10 cUSDC was paid'); assert(bought.token === spend * 10n ** 12n / bought.at, 'the tokens match the printed price');
const big = await order('buy', 900n * usd); assert(big.usdc === 0n && big.token === 0n, 'an order over the limit moves nothing');
const sold = await order('sell', bought.token / 2n); assert(sold.token === -(bought.token / 2n) && sold.usdc > 0n && sold.usdc < spend / 2n, 'selling half back returns a little under half');
process.exit(0);
