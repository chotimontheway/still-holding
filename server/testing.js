// A small chain in memory for the tests: calls with their state, and real encoded events.
import { encodeAbiParameters, encodeEventTopics, getAbiItem, getAddress, verifyTypedData, zeroAddress, zeroHash } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ABI, ADDR, START_BLOCK } from '../shared/chain.js';
import { openStore } from './store.js';

export const START = Number(START_BLOCK);
export const T0 = 1_800_000_000; // the time of START
export const DAY = 86_400, HOUR = 3_600, M = 10n ** 6n;
export const account = privateKeyToAccount(`0x${'11'.repeat(32)}`); // a test key, it never holds anything
export const CALLER = account.address, STRANGER = getAddress(`0x${'22'.repeat(20)}`), CREATOR = getAddress(`0x${'33'.repeat(20)}`);
export const C_TOKEN = getAddress(ADDR.cToken), TOKEN = getAddress(ADDR.token), C_USDC = getAddress(ADDR.cUsdc), USDC = getAddress(ADDR.usdc);
export const VAULT = getAddress(ADDR.vault), DESK = getAddress(ADDR.desk);
export const DESK_TERMS = { cToken: C_TOKEN, capUnits: String(5_000_000n * M) };

const hash = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;

export function fakeChain() {
  const logs = [], calls = [];
  const chain = {
    block: START, calls, logs,
    reads: 0, // getLogs requests
    silent: false, // answers every getLogs with nothing, as a public node may do
    down: false,
    oldUsdc: zeroHash,
    price: () => 4_000_000n, // of the token, by block

    time: (block = chain.block) => T0 + (block - START),
    /** Moves the chain by some seconds. One block is one second here. */
    wait(seconds) { chain.block += seconds; },

    /** Adds an event to the current block. Events with the same `tx` are one transaction. */
    emit(address, abi, eventName, args, tx = logs.length + 1) {
      const { inputs } = getAbiItem({ abi, name: eventName }), hidden = inputs.filter((input) => !input.indexed);
      logs.push({
        address, topics: encodeEventTopics({ abi, eventName, args }), data: encodeAbiParameters(hidden, hidden.map(({ name }) => args[name])),
        blockNumber: BigInt(chain.block), blockTimestamp: BigInt(chain.time()), logIndex: logs.length, transactionHash: hash(tx), args, eventName,
      });
    },
    transfer: (token, from, to, tx) => chain.emit(token, ABI.confidential, 'ConfidentialTransfer', { from: from ?? zeroAddress, to: to ?? zeroAddress, amount: hash(1000 + logs.length) }, tx),
    /** A public conversion: the payment and the new encrypted tokens in one transaction. */
    wrap(token, to, units, tx = logs.length + 1) {
      const [underlying, rate] = token === C_USDC ? [USDC, 1n] : [TOKEN, 10n ** 12n];
      chain.emit(underlying, ABI.erc20, 'Transfer', { from: to, to: token, value: units * rate }, tx);
      chain.transfer(token, null, to, tx);
    },
    unwrap(token, from, units) {
      const request = hash(5000 + logs.length);
      chain.emit(token, ABI.confidential, 'ConfidentialTransfer', { from, to: zeroAddress, amount: request });
      chain.wait(10);
      chain.emit(token, ABI.confidential, 'UnwrapFinalized', { receiver: from, unwrapRequestId: request, encryptedAmount: request, cleartextAmount: units });
    },
    buy(buyer, priceE12) {
      const tx = logs.length + 1;
      chain.transfer(C_USDC, buyer, DESK, tx);
      chain.transfer(C_TOKEN, DESK, buyer, tx);
      chain.emit(DESK, ABI.desk, 'Bought', { buyer, priceE12, paid: hash(1), received: hash(2) }, tx);
    },
    /** @returns {number} the id. The call stays unanswered until `answer`. */
    lock({ caller = CALLER, duration = 7 * DAY, notice = HOUR } = {}) {
      const id = calls.length + 1, lockedAt = chain.time();
      const call = {
        caller, lockedAt, deadline: lockedAt + duration, token: C_TOKEN, exitAt: 0, notice, state: 1, level: 2, viewer: zeroAddress, answeredAt: 0,
        minUnits: 1_000_000n * M, locked: hash(1), allowance: hash(2), meets: hash(3),
      };
      calls.push(call);
      chain.emit(VAULT, ABI.vault, 'CallLocked', { id: BigInt(id), ...call });
      return id;
    },
    answer(id, yes = true) {
      Object.assign(calls[id - 1], { state: yes ? 2 : 3, answeredAt: chain.time() });
      chain.emit(VAULT, ABI.vault, yes ? 'CallOpened' : 'CallNotOpened', { id: BigInt(id) });
    },
    /** A lock that opened two seconds later. */
    open(options) {
      const id = chain.lock(options);
      chain.wait(2);
      chain.answer(id);
      return id;
    },
    exit(id) {
      const exitAt = chain.time() + calls[id - 1].notice;
      calls[id - 1].exitAt = exitAt;
      chain.emit(VAULT, ABI.vault, 'ExitAnnounced', { id: BigInt(id), exitAt });
    },
    withdraw: (id, beforeEnd = true) => chain.emit(VAULT, ABI.vault, 'WithdrawalMade', { id: BigInt(id), beforeEnd, amount: hash(9) }),
  };

  const answers = {
    callCount: () => BigInt(calls.length),
    getCall: ([id]) => ({ ...calls[Number(id) - 1] }),
    infoOf: () => ({ underlying: TOKEN, creator: CREATOR, supplyUnits: 1_000_000_000n * M }),
    core: () => STRANGER,
    tokens: () => Array(20).fill(BigInt(START)),
    name: () => 'Plum <b>', symbol: () => 'PLUM',
    confidentialBalanceOf: () => chain.oldUsdc,
    spotE12: (_, block) => chain.price(block ?? chain.block),
  };
  const alive = () => { if (chain.down) throw new Error('the node is down'); };
  chain.client = {
    async getBlock({ blockNumber } = {}) { alive(); const number = blockNumber ?? BigInt(chain.block); return { number, timestamp: BigInt(chain.time(Number(number))) }; },
    async readContract({ functionName, args, blockNumber }) { alive(); return answers[functionName](args, blockNumber && Number(blockNumber)); },
    async multicall({ contracts }) { alive(); return contracts.map(({ functionName, args }) => answers[functionName](args)); },
    async getLogs({ address, fromBlock, toBlock, event, args }) {
      alive();
      chain.reads++;
      if (chain.silent) return [];
      return logs.filter((entry) => (!address || [address].flat().some((one) => getAddress(one) === getAddress(entry.address)))
        && entry.blockNumber >= fromBlock && entry.blockNumber <= toBlock && (!event || (entry.eventName === 'Transfer' && args.to.includes(entry.args.to))));
    },
    verifyTypedData: (question) => verifyTypedData(question).catch(() => false), // viem's client says false to garbage too
  };
  return chain;
}

export const emptyStore = () => openStore(':memory:');
