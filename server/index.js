// Starts everything: node server/index.js. Settings come from the environment or from .env, see `settings`.
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import { ADDR, RPC_URL, publicClient } from '../shared/chain.js';
import { createAnswers } from './answers.js';
import { createDesk } from './desk.js';
import { createFinalizer, createZama } from './finalizer.js';
import { createHealth } from './health.js';
import { historyClients, pastReader } from './history.js';
import { createApi } from './http.js';
import { createIndexer } from './indexer.js';
import { LOOK_EVERY, createKeeper } from './keeper.js';
import { createPush, loadVapidKeys } from './push.js';
import { log, repeat } from './rpc.js';
import { fileOf, openStore } from './store.js';
import { createWallet } from './wallet.js';
import { createPosts } from './xpost.js';

const ROOT = join(import.meta.dirname, '..');
try { process.loadEnvFile(join(ROOT, '.env')); } catch { /* without the file the environment has everything */ }

const env = process.env;
const settings = {
  rpcUrl: env.BSC_TESTNET_RPC || RPC_URL,
  historyUrl: env.BSC_TESTNET_HISTORY_RPC || undefined, // for blocks that the first node has forgotten
  host: env.HOST || '127.0.0.1',
  port: Number(env.PORT || 8850),
  trustProxy: env.TRUST_PROXY === 'on', // only behind our own proxy, which adds X-Forwarded-For
  dataDir: env.DATA_DIR || join(ROOT, 'data'),
  siteUrl: (env.SITE_URL || 'http://127.0.0.1:5190').replace(/\/$/, ''),
  siteKey: env.SITE_KEY, // the same secret as in the Vercel functions
  // Two wallets that own nothing but gas, so that a slow price sample never holds back an answer. Without its key a job is off.
  finalizerKey: env.FINALIZER !== 'off' && env.FINALIZER_PRIVATE_KEY,
  keeperKey: env.KEEPER !== 'off' && env.KEEPER_PRIVATE_KEY,
};

const client = publicClient(settings.rpcUrl), history = historyClients(settings.historyUrl);
const store = openStore(join(settings.dataDir, fileOf(ADDR))); // a new deployment starts with an empty one
const answers = createAnswers(store);
const desk = createDesk(client);
const zama = createZama({ client, rpcUrl: settings.rpcUrl });
const posts = createPosts({ store, answers, client });
const push = createPush({ store, answers, siteUrl: settings.siteUrl, vapid: loadVapidKeys(settings.dataDir) });
const indexer = createIndexer({ client, history: history.ours, store, deskTerms: desk.terms });

let relayerUp = false;
const stops = [
  repeat('reading the chain', () => (indexer.isWaiting() ? 2 : 5), indexer.round),
  repeat('reading old blocks', 5, indexer.readPast),
  repeat('sending notices', 5, push.round),
  repeat('checking posts', 3600, posts.recheck),
  repeat('checking the relayer', 60, async () => { relayerUp = await zama.isUp(); }),
];

const walletOf = (key) => key && createWallet({ account: privateKeyToAccount(key), client, rpcUrl: settings.rpcUrl });
const finalizer = walletOf(settings.finalizerKey), keeper = walletOf(settings.keeperKey);
if (finalizer) stops.push(repeat('posting answers', 1, createFinalizer({ client, store, wallet: finalizer, reveal: zama.reveal }).round));
if (keeper) stops.push(repeat('writing price samples', LOOK_EVERY, createKeeper({ client, wallet: keeper }).round));
log(`answers: ${finalizer?.address ?? 'off'}, price samples: ${keeper?.address ?? 'off'}`);

const health = createHealth({ store, client, desk, isRelayerUp: () => relayerUp, wallets: [finalizer, keeper].filter(Boolean).map(({ address }) => address) });
stops.push(repeat('checking ourselves', 60, async () => { if (store.head()) await health.round(); }));

const isLocal = !settings.siteUrl.startsWith('https:');
const server = createApi({
  store, client, past: pastReader(client, history.visitors), answers, desk, posts, push, health, trustProxy: settings.trustProxy, siteKey: settings.siteKey,
  origins: [new URL(settings.siteUrl).origin, ...(isLocal ? ['http://localhost:5190', 'http://127.0.0.1:5190'] : [])],
});
server.listen(settings.port, settings.host, () => log(`API on http://${settings.host}:${settings.port}, reading ${new URL(settings.rpcUrl).host}`));

function stop() {
  log('stopping');
  for (const end of stops) end();
  server.close();
  store.close();
  process.exit(0); // Zama's worker threads would keep the process alive
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
