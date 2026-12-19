import { formatEther, parseAbi } from 'viem';
import { pub, account, read, assert, zama } from './lib.mjs';
const ACL = '0x9Adac873Ae2f737AF011f0778305Cff0B220ac36', HCU = '0x7bDfa66E82659de3e47C6bc69E97B82f7142441E';
assert((await pub.getChainId()) === 97, 'chain 97');
for (const n of ['DEPLOYER', 'CALLER', 'VIEWER', 'FINALIZER', 'KEEPER']) { const a = account(n).address; console.log(n, a, formatEther(await pub.getBalance({ address: a })), 'tBNB'); }
assert(!(await read(HCU, parseAbi(['function isAllowlistActivated() view returns (bool)']), 'isAllowlistActivated')), 'Zama computation allowlist is off');
assert(!(await read(ACL, parseAbi(['function paused() view returns (bool)']), 'paused')), 'Zama ACL is not paused');
const z = await zama('CALLER');
const [h] = await z.encrypt('0xbD875FBC6048461f703691793049Da082CeF9e78', 1_000_000n);
assert(h.length === 66, 'an amount encrypts');
z.sdk.terminate(); process.exit(0);
