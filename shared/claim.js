// Links a call to an X account in two directions: the post says whose call it is, the wallet signs the post's address.
import { encodeAbiParameters, keccak256 } from 'viem';
import { ADDR, CHAIN_ID } from './chain.js';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O or U to misread

/** The public code of a call: "SH-12-7K3QXN9D". Tied to this chain, this vault, the call and its caller. */
export function codeOf(id, caller) {
  const hash = BigInt(keccak256(encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'address' }, { type: 'uint256' }, { type: 'address' }],
    [BigInt(CHAIN_ID), ADDR.vault, BigInt(id), caller],
  )));
  const letters = Array.from({ length: 8 }, (_, i) => ALPHABET[Number((hash >> BigInt(251 - 5 * i)) & 31n)]);
  return `SH-${id}-${letters.join('')}`;
}

/** The line that a post must contain, whole. A critic who only names the code does not become the caller by that. */
export const claimLine = (id, caller) => `This is my call: ${codeOf(id, caller)}`;

/** EIP-712 data for viem's signTypedData and verifyTypedData. `postUrl` must be the `url` of parsePostUrl. */
export const typedData = (callId, postUrl) => ({
  domain: { name: 'Still Holding', version: '1', chainId: CHAIN_ID, verifyingContract: ADDR.vault },
  types: { Claim: [{ name: 'callId', type: 'uint256' }, { name: 'postUrl', type: 'string' }] },
  primaryType: 'Claim',
  message: { callId: BigInt(callId), postUrl },
});

/** A pasted link to a post, cleaned up, or null. Tracking parts after the post number are dropped. */
export function parsePostUrl(text) {
  const match = /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,20})(?:[/?#]\S*)?$/.exec(String(text).trim());
  if (!match) return null;
  const [, handle, postId] = match;
  return { url: `https://x.com/${handle}/status/${postId}`, handle, postId };
}

/** When a post was made, in milliseconds. X writes the time into the post number. */
export const postTimeMs = (postId) => Number((BigInt(postId) >> 22n) + 1288834974657n);
