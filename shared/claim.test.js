import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getAddress, hashTypedData, verifyTypedData } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { codeOf, parsePostUrl, postTimeMs, typedData } from './claim.js';

const A = '0x454e7b803ffbf8648515e15faf2c3efeaed6b29e', B = '0x9beEe0291Fe456746a01b9dD2f46667df21f22AA';

test('a code is stable, readable and tied to the call and the caller', () => {
  const code = codeOf(12, A);
  assert.match(code, /^SH-12-[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal(codeOf('12', getAddress(A)), code);
  assert.notEqual(codeOf(13, A).slice(-8), code.slice(-8));
  assert.notEqual(codeOf(12, B), code);
});

test('post links are cleaned up or refused', () => {
  const post = { url: 'https://x.com/nam_calls/status/1999999999999999999', handle: 'nam_calls', postId: '1999999999999999999' };
  for (const text of [post.url, ` ${post.url}?s=20&t=abc `, 'twitter.com/nam_calls/status/1999999999999999999/photo/1', 'https://mobile.x.com/nam_calls/status/1999999999999999999#m']) {
    assert.deepEqual(parsePostUrl(text), post, text);
  }
  for (const text of ['', 'https://x.com/nam_calls', 'https://evil.com/x.com/a/status/1', 'https://x.com.evil.com/a/status/1', 'https://x.com/a/status/1x', 'https://x.com/name_is_far_too_long/status/1']) {
    assert.equal(parsePostUrl(text), null, text);
  }
});

test('post time comes from the post number', () => {
  // The first millisecond of 2026 encoded by hand: (1767225600000 - 1288834974657) * 2^22.
  assert.equal(postTimeMs((1767225600000n - 1288834974657n) << 22n), Date.parse('2026-01-01T00:00:00Z'));
  // A post from X's own API documentation: created_at "Wed Oct 10 20:19:24 +0000 2018".
  assert.equal(new Date(postTimeMs('1050118621198921728')).toISOString().slice(0, 19), '2018-10-10T20:19:24');
});

test('only the calling wallet can sign a claim, for one call and one post', async () => {
  const wallet = privateKeyToAccount(generatePrivateKey());
  const data = typedData(3, 'https://x.com/nam_calls/status/1999999999999999999');
  const signature = await wallet.signTypedData(data);
  assert.equal(await verifyTypedData({ ...data, address: wallet.address, signature }), true);
  assert.equal(await verifyTypedData({ ...data, address: A, signature }), false);
  assert.notEqual(hashTypedData(typedData(4, data.message.postUrl)), hashTypedData(data));
});
