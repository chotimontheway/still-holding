// Our addresses on the chain and the links to them. Free of viem, because the pages of a visitor need nothing more.
import book from '../deployments/97.json' with { type: 'json' };

export const CHAIN_ID = 97;
export const CHAIN_NAME = 'BNB Smart Chain Testnet';

export const ADDR = {
  vault: book.vault.address,
  factory: book.factory.address,
  market: book.market.address,
  feed: book.feed.address,
  desk: book.desk.address, // one desk for one token: the two below
  token: book.token.address,
  cToken: book.cToken.address,
  usdc: book.market.args[2], // test USDC, anyone can mint it
  cUsdc: book.desk.args[2],
};

/** Our own wallets. Calls from them are our examples, and every page says so. */
const OUR_WALLETS = ['0x9beEe0291Fe456746a01b9dD2f46667df21f22AA', '0x0043de7cc188d08d612Cb60D818bE7AEf9B0e422', '0x57a7CAc67738205069D3E26a99EEA647e29ad5C6'];
export const isOurs = (wallet) => OUR_WALLETS.includes(wallet);

const EXPLORER = 'https://testnet.bscscan.com';
export const txUrl = (hash) => `${EXPLORER}/tx/${hash}`;
export const addressUrl = (address) => `${EXPLORER}/address/${address}`;
export const sourceUrl = (address) => `https://repo.sourcify.dev/97/${address}`;
