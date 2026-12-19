// How private is this: the contract addresses, each with Copy, BscScan and its published source on Sourcify.
import openfour from '../../../deployments/openfour-97.json' with { type: 'json' };
import { ADDR } from '../../../shared/addresses.js';
import { $, listenForCopy } from '../ui/dom.js';
import { address } from '../ui/parts.js';

$('#contracts').innerHTML = [
  ['Vault, holds every locked call', ADDR.vault],
  ['Factory of encrypted tokens', ADDR.factory],
  ['Private desk', ADDR.desk],
  ['Price memory of the desk', ADDR.feed],
  ['Reader of OpenFour tokens and prices', ADDR.market],
  ['OpenFour launchpad, our copy', openfour.addresses.core, { source: false }],
  ['Encrypted test USDC, by Zama', ADDR.cUsdc],
].map(([name, value, options = { source: true }]) => address(name, value, options)).join('');
listenForCopy();
