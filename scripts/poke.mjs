// Records a price sample. node scripts/poke.mjs [times] [secondsBetween]
import { wallet, book, artifact, send, read, sleep } from './lib.mjs';
const [times = 1, gap = 290] = process.argv.slice(2).map(Number);
const b = book(), abi = artifact('PriceFeed').abi, desk = artifact('PrivateDesk').abi, w = wallet('DEPLOYER');
for (let i = 0; i < times; i++) {
  if (i) await sleep(gap * 1000);
  await send(w, b.feed.address, abi, 'poke', [b.token.address]);
  const price = await read(b.desk.address, desk, 'buyPriceE12').catch((e) => e.cause?.data?.errorName ?? e.shortMessage);
  console.log(new Date().toISOString(), 'buy price E12', price);
}
process.exit(0);
