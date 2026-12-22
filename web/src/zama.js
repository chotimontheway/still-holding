// Encrypting and decrypting on the visitor's own device. Heavy: load it with `import('./zama.js')`, never statically.
import { MemoryStorage, ZamaSDK, indexedDBStorage, isRetryable, retryAfterSeconds } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import { bscTestnet } from '@zama-fhe/sdk/chains';
import workerUrl from '@zama-fhe/sdk/encrypt.worker.js?worker&url';
import { ABI, ADDR, CHAIN_ID, RPC_URL } from '../../shared/chain.js';
import { Problem } from './errors.js';
import { chain, switchNetwork, wallet } from './wallet.js';

const network = { ...bscTestnet, network: RPC_URL };

const pause = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

const PATIENCE = 8_000; // milliseconds without a new byte, times the number of the try

let lastByte = 0; // when something last arrived, in whichever download
/**
 * Downloads one of our own large files. A connection can break without a word, and then the browser waits a minute or
 * more for it. So a download that stands still is started again. All of them share one line: while another one still
 * gets something, this one only waits for its turn.
 * @returns {Promise<Blob>}
 */
async function download(url) {
  for (let i = 1; ; i++) {
    const stop = new AbortController(), start = Date.now();
    const watch = setInterval(() => { if (Date.now() - Math.max(start, lastByte) > i * PATIENCE) stop.abort(); }, 1000);
    try {
      const answer = await fetch(url, { signal: stop.signal }), parts = [];
      if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
      for (const reader = answer.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) return new Blob(parts, { type: answer.headers.get('content-type') });
        lastByte = Date.now();
        parts.push(value);
      }
    } catch {
      if (i >= 5) throw new Problem('Encrypting needs some large files from this site, and they did not arrive. Your tokens have not moved. Check your connection and try again.', { title: 'The download did not finish.' });
      await pause(i);
    } finally {
      clearInterval(watch);
    }
  }
}

/** One result for this tab. After a failure the next use tries again. */
const once = (load) => {
  let result;
  return () => (result ??= load().catch((error) => { result = undefined; throw error; }));
};

/**
 * Zama's public key and parameters (4.6 MB) from our own address, because the original download can take minutes.
 * The SDK checks their hashes against Zama's contract before it uses them.
 */
async function loadKey() {
  const get = (name) => download(`/fhe/97/${name}`), bytes = async (name) => new Uint8Array(await (await get(name)).arrayBuffer());
  const { keyId, crsId } = JSON.parse(await (await get('meta.json')).text());
  const [key, crs] = await Promise.all([bytes(`${keyId}.pk.bin`), bytes(`${crsId}.crs.bin`)]);
  return {
    publicKeyBytes: { id: keyId, bytes: key },
    crsBytes: { id: crsId, capacity: 2048, bytes: crs },
    metadata: { relayerUrl: network.relayerUrl, chainId: network.id },
  };
}
const ourKey = once(loadKey);

/** The worker that encrypts is another 5 MB, one file. This gives its address in this tab. */
const ourWorker = once(async () => URL.createObjectURL(await download(workerUrl)));

/** Gets everything that encrypting needs, while the visitor still reads. */
function warmUp() {
  for (const get of [ourKey, ourWorker]) get().catch(() => { /* whoever encrypts tries again, and is told */ });
}

/** How long the worker may take to start, in milliseconds. After that the page itself encrypts, and stands still meanwhile. */
const WORKER_START = 30_000;

/** The SDK also stores every number it decrypts. Those stay in this tab: only the reading permission is kept. */
const inThisTab = new MemoryStorage();
const storeFor = (name) => (name.startsWith('zama:decrypt') ? inThisTab : indexedDBStorage);
const storage = {
  get: (name) => storeFor(name).get(name),
  set: (name, value) => storeFor(name).set(name, value),
  delete: (name) => storeFor(name).delete(name),
};

const create = (fheEncryptionKey, offloadWorker = workerUrl) => new ZamaSDK(createConfig({
  chains: [network], publicClient: chain, walletClient: wallet.client, ethereum: wallet.provider, storage,
  permitTTL: 7, // days
  clearCredentialsOnWalletChange: false,
  relayers: { [network.id]: web({ timeout: 180_000, offloadWorker, offloadTimeouts: { spawn: WORKER_START }, ...(fheEncryptionKey && { fheEncryptionKey }) }) },
}));

// Two tools for one wallet. Only encrypting needs the big key, so reading a balance does not wait for its download.
let tools = {}; // { address, reader, writer }

function toolsOf(address) {
  if (tools.address !== address) {
    tools.reader?.terminate();
    tools.writer?.terminate();
    tools = { address };
  }
  return tools;
}
function reader() {
  const own = toolsOf(wallet.address);
  return (own.reader ??= create());
}
async function writer() {
  const [key, offloadWorker] = await Promise.all([ourKey(), ourWorker()]), own = toolsOf(wallet.address);
  return (own.writer ??= create(key, offloadWorker));
}

/** Again after a hiccup of Zama's service. Only for work that sends no transaction. */
async function retry(work, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      return await work();
    } catch (error) {
      const down = error.code === 'RELAYER_REQUEST_FAILED' && (error.statusCode === undefined || error.statusCode >= 500);
      if (i >= tries || !(down || isRetryable(error))) throw error;
      await pause(retryAfterSeconds(error) ?? 2 ** i);
    }
  }
}

/** Encrypts an amount for one contract. @returns {Promise<[handle: string, proof: string]>} its two arguments */
export async function encrypt(contractAddress, value) {
  const tool = await writer();
  const { encryptedValues: [handle], inputProof } = await retry(() =>
    tool.encrypt({ values: [{ value, type: 'euint64' }], contractAddress, userAddress: wallet.address }));
  return [handle, inputProof];
}

/** What one permission covers: the numbers of this token, of encrypted USDC and of the vault. */
const scope = (token) => [token, ADDR.cUsdc, ADDR.vault];

/** Whether this wallet has already signed the permission to read its own numbers. */
export const mayRead = async (token) => reader().permits.hasPermit(scope(token));

/** Asks for that permission: one signature, no fee, good for 7 days on this device. Wallets sign it only on BNB testnet. */
export async function askToRead(token) {
  if (wallet.chainId !== CHAIN_ID && !await mayRead(token)) await switchNetwork();
  return reader().permits.grantPermit(scope(token));
}

const NOTHING = /^0x0*$/;

/** A permission starts when this device says it is now. If its clock is ahead, Zama refuses it until that time. */
const isFromTheFuture = (error) => /requestValidity/.test(error.message);

/** Decrypts one number that this wallet may read. `contract` is the one that holds it. */
export async function read(contractAddress, handle) {
  if (NOTHING.test(handle)) return 0n;
  const tool = reader();
  for (let wait = 1; ; wait *= 2) {
    try {
      return (await retry(() => tool.decryption.decryptValues([{ encryptedValue: handle, contractAddress }])))[handle];
    } catch (error) {
      if (!isFromTheFuture(error)) throw error;
      if (wait > 8) { // 15 seconds in all
        await tool.permits.clear(); // a permission from a wrong clock stays wrong
        throw new Problem('Set the clock of this device to automatic, then try again.', { title: 'The clock of this device is wrong.', kind: 'clock' });
      }
      await pause(wait);
    }
  }
}

/** The encrypted balance of this wallet in one confidential token, decrypted. */
export async function balanceOf(token) {
  const units = await read(token, await chain.readContract({ address: token, abi: ABI.confidential, functionName: 'confidentialBalanceOf', args: [wallet.address] }));
  warmUp(); // who looks at a balance will probably encrypt next
  return units;
}

/** Zama's answer to everybody about a value that a contract made public. It may need some seconds after the block. */
export async function publicAnswer(handle) {
  const tool = reader(), end = Date.now() + 180_000;
  for (let i = 1; ; i++) {
    try {
      const { clearValues, decryptionProof } = await tool.decryption.decryptPublicValues([handle]);
      return { value: clearValues[handle], proof: decryptionProof };
    } catch (error) {
      if (i >= 12 || Date.now() > end) throw error;
      await pause(3);
    }
  }
}
