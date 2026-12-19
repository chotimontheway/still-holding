// Encrypting and decrypting on the visitor's own device. Heavy: load it with `import('./zama.js')`, never statically.
import { MemoryStorage, ZamaSDK, indexedDBStorage, isRetryable, retryAfterSeconds } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import { bscTestnet } from '@zama-fhe/sdk/chains';
import workerUrl from '@zama-fhe/sdk/encrypt.worker.js?worker&url';
import { ABI, ADDR, RPC_URL } from '../../shared/chain.js';
import { Problem } from './errors.js';
import { chain, wallet } from './wallet.js';

const network = { ...bscTestnet, network: RPC_URL };

const STALLED = 8_000; // milliseconds without a single new byte

/**
 * Downloads one of our own large files. A connection can break without a word, and then the browser waits a minute or
 * more for it. So a download that stands still is started again.
 * @returns {Promise<Blob>}
 */
async function download(url, tries = 4) {
  const stop = new AbortController();
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), STALLED); };
  try {
    alive();
    const answer = await fetch(url, { signal: stop.signal }), parts = [];
    if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
    for (const reader = answer.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) return new Blob(parts, { type: answer.headers.get('content-type') });
      alive();
      parts.push(value);
    }
  } catch (error) {
    if (tries <= 1) throw error;
    return await download(url, tries - 1);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Zama's public key and parameters (4.6 MB) from our own address, because the original download can take minutes.
 * The SDK checks their hashes against Zama's contract before it uses them. Without them it downloads its own.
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
let key;
/** One download for this tab. After a failure the next use tries again. */
const ourKey = () => { key ??= loadKey().catch(() => { key = undefined; }); return key; };

let worker;
/** The worker that encrypts is another 5 MB, one file. Its address in this tab, or its usual one when the download failed. */
const ourWorker = () => { worker ??= download(workerUrl).then(URL.createObjectURL, () => { worker = undefined; return workerUrl; }); return worker; };

/** Gets everything that encrypting needs, while the visitor still reads. */
function warmUp() { ourKey(); ourWorker(); }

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

const pause = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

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

/** Asks for that permission: one signature, no fee, good for 7 days on this device. */
export const askToRead = async (token) => reader().permits.grantPermit(scope(token));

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
  const tool = reader();
  for (let i = 1; ; i++) {
    try {
      const { clearValues, decryptionProof } = await tool.decryption.decryptPublicValues([handle]);
      return { value: clearValues[handle], proof: decryptionProof };
    } catch (error) {
      if (i >= 12) throw error;
      await pause(3);
    }
  }
}
