// Publishes the source of our six contracts on Sourcify, so that everyone can compare it with the code on the chain.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, book } from './lib.mjs';

const { market, factory, vault, feed, cToken, desk } = book();
const contracts = { OpenFourMarket: market, ConfidentialTokenFactory: factory, CallVault: vault, PriceFeed: feed, ConfidentialToken: cToken, PrivateDesk: desk };
for (const [name, { address, tx }] of Object.entries(contracts)) {
  execFileSync('forge', [
    'verify-contract', '--chain', '97', '--verifier', 'sourcify', '--watch', '--creation-transaction-hash', tx, address, `src/${name}.sol:${name}`,
  ], { cwd: join(ROOT, 'contracts'), stdio: 'inherit' });
}
