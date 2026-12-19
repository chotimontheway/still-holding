import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADDR } from '../shared/chain.js';
import { fileOf } from './store.js';
import { STRANGER } from './testing.js';

test('a new vault, factory or desk means a new database', () => {
  const files = [ADDR, ...['vault', 'factory', 'desk'].map((name) => ({ ...ADDR, [name]: STRANGER }))].map(fileOf);
  assert.equal(new Set(files).size, 4);
  assert.match(files[0], /^[0-9a-f]{16}\.db$/);
  assert.equal(fileOf({ ...ADDR, vault: ADDR.vault.toLowerCase() }), files[0]);
});
