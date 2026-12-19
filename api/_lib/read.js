// One call, as the page and the share picture need it: the status from the chain, the story from our server.
import { parseAbi, zeroAddress } from 'viem';
import { ABI, ADDR, publicClient } from '../../shared/chain.js';
import { STATUS } from '../../shared/status.js';

const CHAIN_LIMIT = 6_000, SERVER_LIMIT = 1_500; // milliseconds
const OLD_BLOCK = 600; // seconds. A node this far behind cannot tell us the status of today.

const client = publicClient(process.env.BSC_TESTNET_RPC);
const clock = {
  address: client.chain.contracts.multicall3.address,
  abi: parseAbi(['function getBlockNumber() view returns (uint256)', 'function getCurrentBlockTimestamp() view returns (uint256)']),
};
const tokens = new Map(); // a confidential token never changes, so each is read once

const inTime = (promise, ms) =>
  Promise.race([promise, new Promise((_, fail) => { setTimeout(fail, ms, new Error(`No answer in ${ms} ms`)).unref(); })]);

async function tokenOf(confidential) {
  if (!tokens.has(confidential)) {
    const { underlying, creator, supplyUnits } = await client.readContract({
      address: ADDR.factory, abi: ABI.factory, functionName: 'infoOf', args: [confidential],
    });
    const token = { address: underlying, abi: ABI.erc20 };
    const [name, symbol] = await client.multicall({
      allowFailure: false, contracts: [{ ...token, functionName: 'name' }, { ...token, functionName: 'symbol' }],
    });
    tokens.set(confidential, { address: underlying, confidential, name, symbol, creator, supplyUnits: String(supplyUnits) });
  }
  return tokens.get(confidential);
}

/** A wallet that is a contract can change its owner. 0xef0100 marks a normal wallet with EIP-7702 code. */
async function isContract(address) {
  const code = await client.getCode({ address });
  return Boolean(code) && !code.startsWith('0xef0100');
}

/** The call in the shape of our server, read at one block. null when there is no such call. */
async function fromChain(id) {
  const vault = { address: ADDR.vault, abi: ABI.vault, args: [BigInt(id)] };
  const [call, status, block, time] = await client.multicall({
    allowFailure: false,
    contracts: [
      { ...vault, functionName: 'getCall' },
      { ...vault, functionName: 'statusOf' },
      { ...clock, functionName: 'getBlockNumber' },
      { ...clock, functionName: 'getCurrentBlockTimestamp' },
    ],
  });
  const checkedAt = Number(time);
  if (STATUS[status] === 'None') return { call: null, checkedAt };

  const [token, contractWallet] = await Promise.all([tokenOf(call.token), isContract(call.caller)]);
  const { caller, level, minUnits, lockedAt, deadline, notice } = call;
  return {
    checkedAt, block: Number(block), contractWallet,
    call: {
      id, status: STATUS[status], caller, token, level, minUnits: String(minUnits), lockedAt, deadline, notice,
      exitAt: call.exitAt || null, answeredAt: call.answeredAt || null,
      viewer: call.viewer === zeroAddress ? null : call.viewer,
      byCreator: token.creator === caller, x: null, firstPost: null,
    },
  };
}

async function fromServer(id) {
  const answer = await fetch(`${process.env.API_URL}/v1/calls/${id}`, {
    headers: { 'x-site-key': process.env.SITE_KEY ?? '' }, signal: AbortSignal.timeout(SERVER_LIMIT),
  });
  if (!answer.ok) throw new Error(`Our server answered ${answer.status}`);
  return answer.json();
}

/**
 * @param {string} key the number of the call as it stands in the address
 * @returns {Promise<import('../../web/src/callview.js').Page>}
 *   state 'ok': the chain answered. 'missing': there is no such call. 'unknown': the chain did not answer, and `call`
 *   is the last thing our server knew, or null.
 */
export async function readCall(key) {
  if (!/^[1-9]\d{0,8}$/.test(key)) return { state: 'missing', call: null };
  const id = Number(key);
  const [chain, server] = await Promise.allSettled([inTime(fromChain(id), CHAIN_LIMIT), fromServer(id)]);
  const now = Math.floor(Date.now() / 1000);
  const extra = server.status === 'fulfilled' ? server.value : null;

  if (chain.status === 'rejected' || now - chain.value.checkedAt > OLD_BLOCK) {
    if (chain.status === 'rejected') console.error('Chain:', chain.reason.message);
    const last = extra?.vault === ADDR.vault ? extra : null; // the same number in another vault is another call
    return { state: 'unknown', call: last?.call ?? null, checkedAt: last?.asOf ?? null, now };
  }
  const { call, checkedAt, block, contractWallet } = chain.value;
  if (!call) return { state: 'missing', call: null };

  // The chain decides about the call. Our server only adds what the contract does not store, and only to the same call.
  const known = extra?.call?.caller?.toLowerCase() === call.caller.toLowerCase() && extra.call.lockedAt === call.lockedAt;
  if (known) Object.assign(call, { x: extra.call.x, firstPost: extra.call.firstPost, valueUsd: extra.valueUsd });
  return {
    state: 'ok', call, checkedAt, block, contractWallet, now,
    timeline: known ? extra.timeline : null, range: known ? extra.range : null,
    valueUsd: known ? extra.valueUsd : null, tokenCreatedAt: known ? extra.tokenCreatedAt : null,
  };
}
