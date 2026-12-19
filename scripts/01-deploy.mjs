// Deploys the product on BSC testnet and fills up its desk. It can run again at any time: it only does what is missing.
//   node scripts/01-deploy.mjs            first deployment, later only new stock for the desk and gas for the wallets
//   node scripts/01-deploy.mjs --fresh    six new contracts instead of the ones in deployments/97.json
//   --orders 60                           how many buy orders the desk must be able to take, 2 when it is left out
// What the desk needs is bought on the curve. That moves the price, and above 5% every desk for this token pauses for a while.
// The token and the OpenFour set stay in both cases. Stop every program that uses the DEPLOYER wallet first.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { maxUint256, parseEther } from 'viem';
import { ABI } from '../shared/chain.js';
import { CUSDC, PANCAKE_FACTORY, ROOT, USDC, account, artifact, assert, book, deploy, logsOf, mined, pub, read, save, send, wallet } from './lib.mjs';
import { buyOnCurve, createToken, openfour } from './openfour.mjs';

const ORDER_FEE = parseEther('0.0005'); // emptying the desk with orders for nothing must cost something
const { orders, fresh: isFresh } = parseArgs({ options: { orders: { type: 'string', default: '2' }, fresh: { type: 'boolean' } } }).values;
const ORDERS = BigInt(orders), CAP = 5_000_000n * 10n ** 6n; // an order takes at most 0.5% of the supply
const STOCK = { token: ORDERS * CAP, usdc: 5_000n * 10n ** 6n }; // confidential units, 6 decimals both
const OWN = 4_500_000n * 10n ** 18n; // token wei that DEPLOYER keeps, for callers in scripts/trial
const RATE = 10n ** 12n; // token wei in a confidential unit
const GAS = { CALLER: parseEther('0.01'), FINALIZER: parseEther('0.01'), KEEPER: parseEther('0.03') };

const w = wallet('DEPLOYER'), me = w.account.address;
const gasWallets = Object.entries(GAS).map(([name, enough]) => ({ name, enough, address: account(name).address })); // a missing key stops us here

async function deployAll(token) {
  execFileSync('forge', ['build'], { cwd: join(ROOT, 'contracts'), stdio: 'inherit' }); // never an old build
  const market = await deploy(w, 'OpenFourMarket', [openfour.core, PANCAKE_FACTORY, USDC]);
  const factory = await deploy(w, 'ConfidentialTokenFactory', [market.address]);
  const vault = await deploy(w, 'CallVault', [factory.address]);
  const feed = await deploy(w, 'PriceFeed', [market.address]);
  const receipt = await send(w, factory.address, ABI.factory, 'create', [token.address]);
  const { confidential } = logsOf(ABI.factory, receipt, 'ConfidentialTokenCreated')[0].args;
  const cToken = { address: confidential, block: Number(receipt.blockNumber), tx: receipt.transactionHash };
  const desk = await deploy(w, 'PrivateDesk', [factory.address, cToken.address, CUSDC, feed.address, ORDER_FEE, me]);
  return { market, factory, vault, feed, cToken, desk };
}

/** Brings the public budgets of the desk back to STOCK. Tokens that DEPLOYER does not hold are bought on the curve. */
async function fillUp({ token, market, desk }) {
  const { abi } = artifact('PrivateDesk');
  const [tokenBudget, usdcBudget] = await Promise.all(['tokenBudget', 'usdcBudget'].map((name) => read(desk.address, abi, name)));
  const missing = [STOCK.token - tokenBudget, STOCK.usdc - usdcBudget].map((units) => (units > 0n ? units : 0n));
  if (!missing.some(Boolean)) return;

  const held = await read(token.address, ABI.erc20, 'balanceOf', [me]), short = missing[0] * RATE + OWN - held;
  if (missing[0] && short > 0n) await buyOnCurve(w, market.address, token.address, short);
  if (missing[1]) await send(w, USDC, ABI.erc20, 'mint', [me, missing[1]]);
  for (const coin of [token.address, USDC]) await send(w, coin, ABI.erc20, 'approve', [desk.address, maxUint256]);
  await send(w, desk.address, abi, 'fund', missing);
}

if (!book().token) save({ ...book(), token: await createToken(w, w, { name: 'Plum', symbol: 'PLUM' }) });
// Saved in one piece, so a deployment that stops halfway leaves the old one in place.
if (isFresh || !book().desk) save({ chainId: 97, token: book().token, ...await deployAll(book().token) });

await fillUp(book());
assert(await read(book().desk.address, ABI.desk, 'buyOrdersLeft') >= ORDERS, `the desk takes ${ORDERS} buy orders`);

for (const { name, enough, address } of gasWallets) {
  if (await pub.getBalance({ address }) > enough / 2n) continue;
  await mined(await w.sendTransaction({ to: address, value: enough, gasPrice: 100_000_000n }), `gas for ${name}`);
}
console.log(book());
process.exit(0);
