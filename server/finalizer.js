// Posts Zama's yes or no for every new call. Anyone may do this, so another sender can be faster: that is fine.
import { MemoryStorage, ZamaSDK } from '@zama-fhe/sdk';
import { bscTestnet as zamaChain } from '@zama-fhe/sdk/chains';
import { node } from '@zama-fhe/sdk/node';
import { createConfig } from '@zama-fhe/sdk/viem';
import { ABI, ADDR } from '../shared/chain.js';
import { CHECK_WINDOW } from '../shared/status.js';
import { brief, log, refusal } from './rpc.js';

const CHECKING = 1; // CallVault.State
const GAS_PRICE_GWEI = '0.1'; // mined within about a second. Somebody is watching "Checking" on their screen.

/** Asks Zama's relayer to open one public yes or no. Needs no wallet and no signature. */
export function createZama({ client, rpcUrl }) {
  const chain = { ...zamaChain, network: rpcUrl };
  const sdk = new ZamaSDK(createConfig({
    chains: [chain], publicClient: client, walletClient: client, storage: new MemoryStorage(), // a client without account: read only
    relayers: { [chain.id]: node({ timeout: 60_000 }) }, runtime: { numberOfThreads: 1 },
  }));
  return {
    async reveal(handle) {
      const { clearValues, decryptionProof } = await sdk.decryption.decryptPublicValues([handle]);
      return { meets: clearValues[handle], proof: decryptionProof };
    },
    isUp: () => fetch(`${chain.relayerUrl}/v2/keyurl`, { signal: AbortSignal.timeout(8_000) }).then((answer) => answer.ok, () => false),
  };
}

/** @param {{client: import('viem').PublicClient, store: object, wallet: {send: Function}, reveal: (handle: string) => Promise<{meets: boolean, proof: string}>}} parts */
export function createFinalizer({ client, store, wallet, reveal }) {
  const plans = new Map(); // call id -> { since, next, busy }, in ms. Lost on a restart, then it simply starts again.
  const vault = { address: ADDR.vault, abi: ABI.vault };

  async function finalize(id) {
    const call = await client.readContract({ ...vault, functionName: 'getCall', args: [BigInt(id)] });
    if (call.state !== CHECKING) return;
    const { meets, proof } = await reveal(call.meets);
    const hash = await wallet.send({ ...vault, functionName: 'finalize', args: [BigInt(id), meets, proof] }, GAS_PRICE_GWEI);
    log(`call ${id}: posted "${meets ? 'yes' : 'no'}"`, hash);
  }

  /** Starts what is due. Every 3 seconds in the first minute, then slower and slower, until the 24 hours are over. */
  async function round() {
    const now = Date.now();
    const open = store.all('SELECT id FROM calls WHERE state = ? AND locked_at > ?', CHECKING, Math.floor(now / 1000) - CHECK_WINDOW);
    for (const id of plans.keys()) if (!open.some((call) => call.id === id)) plans.delete(id);

    await Promise.all(open.map(async ({ id }) => {
      const plan = plans.get(id) ?? { since: now, next: now, busy: false };
      plans.set(id, plan);
      if (plan.busy || now < plan.next) return;
      plan.busy = true;
      try {
        await finalize(id);
        plan.next = Date.now() + 15_000; // the indexer needs a moment to see it
      } catch (error) {
        const waited = Date.now() - plan.since;
        plan.next = Date.now() + (waited < 60_000 ? 3_000 : Math.min(waited / 4, 600_000));
        if (refusal(error) !== 'WrongState') log(`call ${id}: no answer posted yet:`, error.name, brief(error)); // WrongState: somebody was faster
      }
      plan.busy = false;
    }));
  }

  return { round };
}
