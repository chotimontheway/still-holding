// A wallet of the server. It owns nothing but gas.
import { WaitForTransactionReceiptTimeoutError, createWalletClient, http, parseGwei } from 'viem';
import { bscTestnet } from 'viem/chains';

const WAIT_MS = 45_000;
const NONCE_TAKEN = /nonce too low|replacement transaction underpriced|already known/i; // another program uses this wallet too

/** @returns {{address: string, send: (call: object, gasPriceGwei: string) => Promise<string>}} send gives the hash once the chain accepted it */
export function createWallet({ account, client, rpcUrl }) {
  const wallet = createWalletClient({ account, chain: bscTestnet, transport: http(rpcUrl, { retryCount: 2 }) });
  let queue = Promise.resolve(), stuck = 0;

  async function sendNow(call, gasPriceGwei) {
    const { request } = await client.simulateContract({ account, ...call }); // a refusal shows here, for free
    const gas = await client.estimateContractGas({ account, ...call }) * 13n / 10n;
    for (let attempt = 1; ; attempt++) {
      try {
        // After a transaction that nobody picked up: take its place and pay more.
        const nonce = await client.getTransactionCount({ address: account.address, blockTag: stuck ? 'latest' : 'pending' });
        const gasPrice = parseGwei(gasPriceGwei) * 2n ** BigInt(Math.min(stuck, 4));
        const hash = await wallet.writeContract({ ...request, gas, gasPrice, nonce });
        const receipt = await client.waitForTransactionReceipt({ hash, timeout: WAIT_MS, pollingInterval: 1_000 });
        stuck = 0;
        if (receipt.status !== 'success') throw new Error(`${call.functionName} was refused on chain: ${hash}`);
        return hash;
      } catch (error) {
        if (error instanceof WaitForTransactionReceiptTimeoutError) stuck++;
        if (attempt === 4 || !NONCE_TAKEN.test(error.details ?? '')) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1_500));
      }
    }
  }

  return {
    address: account.address,
    /** One at a time, so that two parts of the server never use the same nonce. */
    send(call, gasPriceGwei) {
      const sent = queue.then(() => sendNow(call, gasPriceGwei));
      queue = sent.catch(() => {});
      return sent;
    },
  };
}
