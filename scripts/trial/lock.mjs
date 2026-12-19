// The core promise on the real network: lock an encrypted amount, get one public yes or no, try to break the rules.
// The amounts are random and not printed, because the calls stay on the chain.
import { randomInt } from 'node:crypto';
import { encodeAbiParameters, maxUint256, parseAbi, parseUnits } from 'viem';
import { ABI } from '../../shared/chain.js';
import { pub, wallet, account, book, send, read, artifact, logsOf, assert, zama, sleep } from '../lib.mjs';
const b = book(), V = artifact('CallVault').abi, C = artifact('ConfidentialToken').abi;
const d = wallet('DEPLOYER'), z = await zama('CALLER'), me = z.w.account.address, M = 10n ** 6n;
const terms = (level, duration, notice) => encodeAbiParameters([{ type: 'tuple', components: [{ type: 'uint8' }, { type: 'uint32' }, { type: 'uint32' }] }], [[level, duration, notice]]);
const status = async (id) => ['None', 'Checking', 'NotOpened', 'TakenBack', 'Holding', 'ExitAnnounced', 'Broken', 'Kept'][await read(b.vault.address, V, 'statusOf', [id])];
const balance = async () => z.decrypt(b.cToken.address, await read(b.cToken.address, C, 'confidentialBalanceOf', [me]));
const between = (from, to) => BigInt(randomInt(from, to)) * 10n ** 3n; // in thousandths of a token
const times = {};

if ((await balance()) < 4_500_000n * M) {
  await send(d, b.token.address, parseAbi(['function transfer(address to, uint256 amount) returns (bool)']), 'transfer', [me, parseUnits('4500000', 18)]);
  await send(z.w, b.token.address, ABI.erc20, 'approve', [b.cToken.address, maxUint256]);
  await send(z.w, b.cToken.address, C, 'wrap', [me, parseUnits('4500000', 18)]);
}

async function lock(amount, level, duration, notice) {
  const before = await balance();
  const [h, p] = await z.encrypt(b.cToken.address, amount);
  const r = await send(z.w, b.cToken.address, C, 'confidentialTransferAndCall', [b.vault.address, h, p, terms(level, duration, notice)]);
  const { id, meets } = logsOf(V, r, 'CallLocked')[0].args;
  const t = Date.now();
  let a; for (let i = 0; ; i++) { try { a = await z.reveal(meets); break; } catch (e) { if (i > 40) throw e; await sleep(1500); } }
  const s = (Date.now() - t) / 1000; console.log(`  Zama answered ${a.value} after ${s.toFixed(1)} s`); (times.answer ??= []).push(s);
  if (a.value) {
    let forged = false; try { await pub.simulateContract({ account: z.w.account, address: b.vault.address, abi: V, functionName: 'finalize', args: [id, !a.value, a.proof] }); } catch { forged = true; }
    assert(forged, 'a flipped answer is refused');
  }
  times.lockGas = Number(r.gasUsed);
  try { times.finalizeGas = Number((await send(d, b.vault.address, V, 'finalize', [id, a.value, a.proof])).gasUsed); }
  catch (e) { if ((await status(id)) === 'Checking') throw e; console.log('  our server posted the answer first'); }
  return { id, yes: a.value, moved: before - (await balance()) };
}
const amount = between(1_300_000_000, 2_200_000_000), fifth = amount / 5n, part = fifth / 2n;
const good = await lock(amount, 2, 86400, 3600);
assert(good.yes && (await status(good.id)) === 'Holding', `call ${good.id} is Holding`); assert(good.moved === amount, 'exactly this amount left the wallet');
const bad = await lock(between(100_000_000, 1_200_000_000), 2, 86400, 3600);
assert(!bad.yes && (await status(bad.id)) === 'NotOpened', 'a lock under the minimum does not open'); assert(bad.moved === 0n, 'its tokens came straight back');

const c = await read(b.vault.address, V, 'getCall', [good.id]);
assert((await z.decrypt(b.vault.address, c.locked)) === amount, 'the caller can read the locked amount');
assert((await z.decrypt(b.vault.address, c.allowance)) === fifth, 'the caller may take a fifth');
async function take(amount) {
  const [h, p] = await z.encrypt(b.vault.address, amount);
  const r = await send(z.w, b.vault.address, V, 'withdraw', [good.id, h, p]);
  return z.decrypt(b.cToken.address, logsOf(V, r, 'WithdrawalMade')[0].args.amount);
}
assert((await take(fifth + 1n)) === 0n, 'one unit over 20% moves nothing');
assert((await take(part)) === part, 'a smaller part may leave');
assert((await take(fifth - part + 1n)) === 0n, 'a second part over the rest moves nothing');

await send(z.w, b.vault.address, V, 'allowViewer', [good.id, account('VIEWER').address]);
const v = await zama('VIEWER'), now = await read(b.vault.address, V, 'getCall', [good.id]);
assert((await v.decrypt(b.vault.address, now.locked)) === amount - part, 'the chosen viewer reads what is left');
let shut = false; try { await v.decrypt(b.vault.address, now.allowance); } catch { shut = true; } assert(shut, 'and nothing else');
await send(z.w, b.vault.address, V, 'announceExit', [good.id]);
assert((await status(good.id)) === 'ExitAnnounced', 'the exit is announced');
let early = false; try { await pub.simulateContract({ account: z.w.account, address: b.vault.address, abi: V, functionName: 'withdrawAll', args: [good.id] }); } catch { early = true; }
assert(early, 'nothing leaves during the notice');
// A second call is left alone so that a real Kept exists after 24 hours.
const keep = await lock(between(1_300_000_000, 2_200_000_000), 2, 86400, 3600); assert(keep.yes, `call ${keep.id} will be kept`);
console.log(times);
process.exit(0);
