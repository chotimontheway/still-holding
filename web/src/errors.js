// Turns what contracts, wallets and Zama answer into plain words: what happened, and whether anything moved.
import { amount, price } from '../../shared/format.js';

/** A problem that we noticed ourselves, already in words. `kind` lets a page offer the right next step. */
export class Problem extends Error {
  constructor(text, { title = '', kind = '' } = {}) {
    super(text);
    this.title = title;
    this.kind = kind;
  }
}

/** Why a contract refused, by the name of its error. Each is a whole sentence. */
const REFUSALS = {
  // CallVault
  NotCaller: 'Only the wallet that made this call can do that.',
  WrongState: 'This call is in another state now. Reload the page to see it.',
  CheckWindowOver: 'The 24 hours for the answer are over. The caller can take the tokens back.',
  CheckWindowOpen: 'The tokens can be taken back 24 hours after the lock, not earlier.',
  TooLateToExit: 'The lock ends sooner than the notice would. Just wait, and the call is kept.',
  ExitAlreadyAnnounced: 'The exit is already announced.',
  NotFree: 'Everything can leave only when the lock or the exit notice has ended.',
  BadViewer: 'One call can be shown to one other wallet, once.',
  BadTerms: 'The contract does not take this length or this notice.',
  // PrivateDesk and PriceFeed
  PricePassedLimit: (now) => `The price passed your limit, so nothing was traded. It is ${price(now)} USDC now.`,
  NoOrdersLeft: 'The desk has no orders left on this side.',
  WalletLimit: 'This wallet has used all its orders for today. The count starts again at 00:00 UTC.',
  WrongFee: 'The order fee does not match. Reload the page and try again.',
  PriceStale: 'The desk is paused, because it has no fresh price.',
  NotEnoughSamples: 'The desk is warming up. It needs more prices before it opens.',
  PriceMovingTooFast: 'The desk is paused, because the price is moving too fast.',
  MarketClosed: 'This token has no open market right now, so the desk has no price.',
  ERC7984UnauthorizedSpender: 'The permission for the desk has just ended. Stop here and send the order again.',
  // Tokens
  InvalidUnwrapRequest: 'This conversion is already finished.',
  NotStandardToken: 'Only plain tokens launched with OpenFour can be locked here. Tokens with a tax or other extras cannot.',
  SupplyOutOfRange: 'The supply of this token is too small or too large to be encrypted.',
  AlreadyCreated: 'This token already has an encrypted version.',
};

/** The names viem, the wallets and Zama's SDK use when a service did not answer. */
const ZAMA_DOWN = ['RELAYER_REQUEST_FAILED', 'DECRYPTION_FAILED', 'ENCRYPTION_FAILED', 'PERMIT_CHECK_UNAVAILABLE', 'CONFIGURATION', 'NO_CIPHERTEXT', 'ENCRYPT_OFFLOAD_UNAVAILABLE'];
const CHAIN_DOWN = ['HttpRequestError', 'TimeoutError', 'RpcRequestError'];

/** The error and everything it was caused by, outermost first. */
function* causes(error) {
  for (let e = error, depth = 0; e && depth < 12; e = e.cause, depth++) yield e;
}
const find = (error, test) => { for (const e of causes(error)) if (test(e)) return e; return null; };

/** What the node or the wallet said, the best text first. MetaMask puts the real reason into `data`, under a general message. */
function reasons(error) {
  const all = [...causes(error)];
  return [...all.map((e) => e.data?.message), ...all.map((e) => e.details), error?.shortMessage ?? error?.message ?? error]
    .filter((text) => text && typeof text === 'string').map((text) => text.replace(/\s+/g, ' ').trim());
}

/** The contract error behind a failed call: { errorName, args }, or null. */
export const refusalOf = (error) => find(error, (e) => e.data?.errorName)?.data ?? null;

export const isRejected = (error) =>
  Boolean(find(error, (e) => e.code === 4001 || e.code === 'SIGNING_REJECTED' || e.name === 'UserRejectedRequestError'));

/**
 * @param {unknown} error
 * @param {{sent?: boolean}} context sent: a transaction of this step is already on its way
 * @returns {{title: string, text: string, kind: string}} plain text
 */
export function explain(error, { sent = false } = {}) {
  const own = find(error, (e) => e instanceof Problem || e.name === 'ApiError');
  if (own) return { title: own.title ?? '', text: own.message, kind: own.kind ?? '' };
  if (isRejected(error)) return { title: 'You cancelled in your wallet.', text: 'Nothing was sent.', kind: 'rejected' };

  const refusal = refusalOf(error);
  if (refusal) {
    const reason = REFUSALS[refusal.errorName] ?? `The contract answered: ${refusal.errorName}.`;
    return {
      title: sent ? 'The transaction failed.' : 'Nothing was sent.',
      text: typeof reason === 'function' ? reason(...refusal.args) : reason,
      kind: refusal.errorName,
    };
  }
  if (find(error, (e) => e.code === -32002)) {
    return { title: 'Your wallet is already asking you something.', text: 'Open it and finish that request first.', kind: 'busy' };
  }
  const said = reasons(error);
  if (said.some((text) => /insufficient funds/i.test(text))) {
    return { title: 'Not enough test BNB for the fee.', text: 'Nothing was sent. Test BNB is free.', kind: 'gas' };
  }
  if (said.some((text) => /txpool is full/i.test(text))) {
    return { title: 'BNB testnet is too busy right now.', text: 'Nothing was sent. Try again in a minute.', kind: 'chain' };
  }
  if (find(error, (e) => e.code === 'NOT_ENTITLED')) {
    return { title: 'This wallet may not read that amount.', text: 'Only the caller, and a wallet the caller picked, can read it.', kind: 'private' };
  }
  if (find(error, (e) => ZAMA_DOWN.includes(e.code))) {
    return {
      title: "Zama's service is not answering.",
      text: sent ? 'Your transaction went through. Only the reading is late, so try again in a minute.' : 'Nothing was sent and your tokens have not moved. Try again in a minute.',
      kind: 'zama',
    };
  }
  if (find(error, (e) => e.name === 'WaitForTransactionReceiptTimeoutError')) {
    return { title: 'Your transaction is not in a block yet.', text: 'It was sent. Try again to wait longer, or speed it up in your wallet.', kind: 'chain' };
  }
  if (find(error, (e) => CHAIN_DOWN.includes(e.name))) {
    return {
      title: 'BNB testnet is not answering.',
      text: sent ? 'Your transaction was sent. Try again to see how it ended.' : 'Nothing was sent. Check your connection and try again.',
      kind: 'chain',
    };
  }
  return { title: sent ? 'We do not know yet how this ended.' : 'That did not work.', text: `Your wallet or the network said: ${said[0] ?? 'nothing we can read.'}`, kind: '' };
}

/** "0.0012": native coin, 4 decimals, rounded up for what is needed and down for what is there. */
export const bnb = (wei, { up = false } = {}) => amount(wei / 10n ** 12n, { digits: 4, up });
