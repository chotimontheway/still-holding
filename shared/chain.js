// The chain and the parts of each contract that this project uses, with the addresses of addresses.js.
import { createPublicClient, http, parseAbi } from 'viem';
import { bscTestnet } from 'viem/chains';
import book from '../deployments/97.json' with { type: 'json' };

export * from './addresses.js';
export const RPC_URL = 'https://bsc-testnet-rpc.publicnode.com';

/** No event of ours is older than this block. */
export const START_BLOCK = BigInt(book.factory.block);
/** No price can be read before this one. */
export const FEED_BLOCK = BigInt(book.feed.block);

export const publicClient = (rpcUrl = RPC_URL) =>
  createPublicClient({ chain: bscTestnet, transport: http(rpcUrl, { retryCount: 3, timeout: 10_000 }) });

// Encrypted values (euint64, ebool) are bytes32 handles in every ABI. Errors are listed so that viem can name them.
const FHE_ERRORS = [
  'error SenderNotAllowedToUseHandle(bytes32 handle, address sender)',
  'error InvalidKMSSignatures()',
];

export const ABI = {
  vault: /* @__PURE__ */ parseAbi([
    'struct Call { address caller; uint48 lockedAt; uint48 deadline; address token; uint48 exitAt; uint32 notice; uint8 state; uint8 level; address viewer; uint48 answeredAt; uint64 minUnits; bytes32 locked; bytes32 allowance; bytes32 meets; }',
    'function callCount() view returns (uint256)',
    'function getCall(uint256 id) view returns (Call)',
    'function statusOf(uint256 id) view returns (uint8)',
    'function finalize(uint256 id, bool meets, bytes decryptionProof)',
    'function takeBack(uint256 id) returns (bytes32 sent)',
    'function announceExit(uint256 id)',
    'function withdraw(uint256 id, bytes32 encAmount, bytes proof) returns (bytes32 sent)',
    'function withdrawAll(uint256 id) returns (bytes32 sent)',
    'function allowViewer(uint256 id, address viewer)',
    'event CallLocked(uint256 indexed id, address indexed caller, address indexed token, uint8 level, uint64 minUnits, uint48 lockedAt, uint48 deadline, uint32 notice, bytes32 meets)',
    'event CallOpened(uint256 indexed id)',
    'event CallNotOpened(uint256 indexed id)',
    'event CallTakenBack(uint256 indexed id)',
    'event ExitAnnounced(uint256 indexed id, uint48 exitAt)',
    'event WithdrawalMade(uint256 indexed id, bool beforeEnd, bytes32 amount)',
    'event ViewerAllowed(uint256 indexed id, address indexed viewer, bytes32 amount)',
    'error OperatorNotAllowed()',
    'error BadTerms()',
    'error NotCaller()',
    'error WrongState()',
    'error CheckWindowOver()',
    'error CheckWindowOpen()',
    'error TooLateToExit()',
    'error ExitAlreadyAnnounced()',
    'error NotFree()',
    'error BadViewer()',
    ...FHE_ERRORS,
  ]),
  /** Every confidential token, cUSDC included. */
  confidential: /* @__PURE__ */ parseAbi([
    'function name() view returns (string)',
    'function symbol() view returns (string)',
    'function confidentialBalanceOf(address account) view returns (bytes32)',
    'function isOperator(address holder, address spender) view returns (bool)',
    'function setOperator(address operator, uint48 until)',
    'function wrap(address to, uint256 amount) returns (bytes32)',
    'function unwrap(address from, address to, bytes32 encryptedAmount, bytes inputProof) returns (bytes32)',
    'function finalizeUnwrap(bytes32 unwrapRequestId, uint64 unwrapAmountCleartext, bytes decryptionProof)',
    'function confidentialTransferAndCall(address to, bytes32 encryptedAmount, bytes inputProof, bytes data) returns (bytes32)',
    'event ConfidentialTransfer(address indexed from, address indexed to, bytes32 indexed amount)',
    'event UnwrapRequested(address indexed receiver, bytes32 indexed unwrapRequestId, bytes32 amount)',
    'event UnwrapFinalized(address indexed receiver, bytes32 indexed unwrapRequestId, bytes32 encryptedAmount, uint64 cleartextAmount)',
    'error ERC7984UnauthorizedSpender(address holder, address spender)',
    'error ERC7984UnauthorizedUseOfEncryptedAmount(bytes32 amount, address user)',
    'error ERC7984TotalSupplyOverflow()',
    'error InvalidUnwrapRequest(bytes32 unwrapRequestId)',
    'error SafeERC20FailedOperation(address token)',
    ...FHE_ERRORS,
  ]),
  factory: /* @__PURE__ */ parseAbi([
    'struct TokenInfo { address underlying; address creator; uint64 supplyUnits; }',
    'function confidentialOf(address underlying) view returns (address)',
    'function infoOf(address confidential) view returns (TokenInfo)',
    'function create(address underlying) returns (address confidential)',
    'event ConfidentialTokenCreated(address indexed underlying, address indexed confidential, address indexed creator, uint64 supplyUnits)',
    'error AlreadyCreated(address confidential)',
    'error UnknownToken(address confidential)',
    'error SupplyOutOfRange(uint256 supplyUnits)',
    'error NotStandardToken()',
  ]),
  feed: /* @__PURE__ */ parseAbi([
    'struct Slot { uint64 low; uint64 high; uint32 index; uint48 at; }',
    'function poke(address token)',
    'function slots(address token) view returns (Slot[6])',
    'function SLOT() view returns (uint256)',
    'function MIN_SLOTS() view returns (uint256)',
    'function MAX_AGE() view returns (uint256)',
    'function MAX_GAP_BPS() view returns (uint256)',
    'function spotE12(address token) view returns (uint64)',
    'event Poked(address indexed token, uint64 priceE12)',
    'error DirectCallsOnly()',
    'error PriceOutOfRange()',
    'error PriceStale()',
    'error NotEnoughSamples()',
    'error PriceMovingTooFast()',
    'error MarketClosed(uint8 phase)',
  ]),
  desk: /* @__PURE__ */ parseAbi([
    'function cToken() view returns (address)',
    'function capUnits() view returns (uint64)',
    'function orderFee() view returns (uint256)',
    'function SPREAD_BPS() view returns (uint256)',
    'function ORDERS_PER_WALLET() view returns (uint256)',
    'function ordersOn(address wallet, uint256 day) view returns (uint256)',
    'function buyPriceE12() view returns (uint64)',
    'function sellPriceE12() view returns (uint64)',
    'function maxUsdcPerOrder(uint64 priceE12) view returns (uint64)',
    'function buyOrdersLeft() view returns (uint256)',
    'function sellOrdersLeft() view returns (uint256)',
    'function buy(bytes32 encUsdc, bytes proof, uint64 maxPriceE12) payable returns (bytes32 received)',
    'function sell(bytes32 encAmount, bytes proof, uint64 minPriceE12) payable returns (bytes32 received)',
    'event Bought(address indexed buyer, uint64 priceE12, bytes32 paid, bytes32 received)',
    'event Sold(address indexed seller, uint64 priceE12, bytes32 sold, bytes32 received)',
    'error PricePassedLimit(uint64 priceE12)',
    'error NoOrdersLeft()',
    'error WalletLimit()',
    'error WrongFee()',
    'error FeeNotSent()',
    'error PriceStale()',
    'error NotEnoughSamples()',
    'error PriceMovingTooFast()',
    'error MarketClosed(uint8 phase)',
    'error ERC7984UnauthorizedSpender(address holder, address spender)',
    ...FHE_ERRORS,
  ]),
  /** A plain token, and test USDC with its open `mint`. */
  erc20: /* @__PURE__ */ parseAbi([
    'function name() view returns (string)',
    'function symbol() view returns (string)',
    'function balanceOf(address account) view returns (uint256)',
    'function allowance(address owner, address spender) view returns (uint256)',
    'function approve(address spender, uint256 amount) returns (bool)',
    'function mint(address to, uint256 amount)',
    'event Transfer(address indexed from, address indexed to, uint256 value)',
  ]),
};
