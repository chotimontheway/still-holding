// Facts about a token that never change: name, creator, supply, age. Names are written by strangers: never trust them as HTML.
import { getAddress, parseAbi } from 'viem';
import { ABI, ADDR } from '../shared/chain.js';
import { refusal } from './rpc.js';

const MARKET = parseAbi([
  'struct Info { address creator; address vault; address curve; uint256 maxSupply; }',
  'function requireStandard(address token) view returns (Info)',
  'function core() view returns (address)',
  'error NotStandardToken()',
]);
// OpenFour's record of a token, read as plain words. Word 16 is the block in which it was created.
const CORE = parseAbi(['function tokens(address token) view returns (uint256[20])']);
const CREATED_BLOCK = 16;

/** Token wei in one confidential unit: 18 decimals against 6. */
export const TOKEN_RATE = 10n ** 12n;

/**
 * @param {Function} past reads an old block, see `pastReader`
 * @returns {Promise<{address: string, name: string, symbol: string, creator: string, supplyUnits: string, createdAt: number}>}
 */
export async function describeToken(client, past, address, creator, supplyUnits) {
  const core = await client.readContract({ address: ADDR.market, abi: MARKET, functionName: 'core' });
  const [name, symbol, record] = await client.multicall({
    allowFailure: false,
    contracts: [
      { address, abi: ABI.erc20, functionName: 'name' },
      { address, abi: ABI.erc20, functionName: 'symbol' },
      { address: core, abi: CORE, functionName: 'tokens', args: [address] },
    ],
  });
  const created = await past((node) => node.getBlock({ blockNumber: record[CREATED_BLOCK] }));
  return {
    address: getAddress(address), name: name.slice(0, 80), symbol: symbol.slice(0, 30), creator,
    supplyUnits: String(supplyUnits), createdAt: Number(created.timestamp),
  };
}

/** A standard OpenFour token that has no encrypted version yet, as the API shows it, or null for any other address. */
export async function findStandardToken(client, past, address) {
  try {
    const info = await client.readContract({ address: ADDR.market, abi: MARKET, functionName: 'requireStandard', args: [address] });
    const { createdAt, ...token } = await describeToken(client, past, address, info.creator, info.maxSupply / TOKEN_RATE);
    return { ...token, confidential: null };
  } catch (error) {
    if (refusal(error) === null) throw error;
    return null;
  }
}
