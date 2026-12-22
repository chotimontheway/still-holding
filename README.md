# Still Holding

A crypto caller tells followers to buy a token, and may already be selling their own. A caller who wants to prove otherwise can show a wallet or a normal lock, but then everybody sees the amount and can trade against it.

Still Holding is for callers who want to prove that they keep at least a part, without showing how much, and for the people who follow them. It does not show what they do with other wallets. The caller locks tokens with an encrypted amount and a deadline.
Everyone sees one proven fact, for example "at least 0.1% of the supply", and never the exact amount.
If the caller wants out early, they must announce it 1, 6 or 24 hours before, and the call counts as broken for good.

The amounts are encrypted with [Zama's FHEVM](https://docs.zama.org). The tokens are launched with [OpenFour](https://github.com/four-meme-community/openfour-docs), the open launchpad contracts of Four.meme.

**Live:** https://stillholding.moonshiftlabs.xyz

See [a call that is held](https://stillholding.moonshiftlabs.xyz/c/7), [one that was broken](https://stillholding.moonshiftlabs.xyz/c/3) and [one that never opened, because too little was sent](https://stillholding.moonshiftlabs.xyz/c/2).

![A call page: at least 1% of the supply is locked, the exact amount is hidden](docs/call.png)

Try it yourself in a few minutes, with a browser wallet:

1. Get free test BNB from the [faucet](https://www.bnbchain.org/en/testnet-faucet). It gives it only to a wallet that has 0.002 real BNB on BNB Smart Chain. The BNB Chain docs list [other ways to get test BNB](https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/).
2. Open [Make a call](https://stillholding.moonshiftlabs.xyz/make). On that page you get free test USDC, convert it to encrypted USDC, and buy some $PLUM with it at the private desk.
3. Choose a minimum and a time, and lock. Zama's answer usually arrives about 10 seconds later.

The first calls are our own examples, and the site marks them. They come from 0x9beEe0291Fe456746a01b9dD2f46667df21f22AA, 0x0043de7cc188d08d612Cb60D818bE7AEf9B0e422 and 0x57a7CAc67738205069D3E26a99EEA647e29ad5C6.

This is a testnet project on BNB Smart Chain Testnet (chain 97). The tokens have no value and nobody outside has audited the contracts.

More: [PRIVACY.md](PRIVACY.md), [LIMITS.md](LIMITS.md), [TESTING.md](TESTING.md), and [what is missing before mainnet](LIMITS.md#needed-before-mainnet)

## How it works

```mermaid
sequenceDiagram
    participant C as Caller's browser
    participant V as CallVault
    participant Z as Zama
    participant E as Everyone
    C->>V: locks an encrypted amount, with a public minimum and deadline
    V->>V: compares, still encrypted: amount >= 1.25 x minimum?
    Note over V: too little: all goes back at once
    Z->>E: opens only the yes or no, signed
    E->>V: anyone posts the signed answer (our server does it)
    V->>E: Still holding, Exit announced, Call broken or Kept
```

1. Before the end, at most 20% of the locked amount can leave in total. That is why the lock must be 1.25 times the minimum. A request above the 20% moves 0, and only the caller can tell.
2. After the deadline, or after an announced exit, the caller takes out everything.
3. `CallVault` has no owner, no upgrade and no pause.

To get encrypted tokens, a caller converts normal ones, which shows the amount, or buys them at a small private desk, which hides the size of the order.

## What is private

| Public | Hidden |
| --- | --- |
| Wallet, token, times, promised minimum, desk price, every step that was taken | The amounts of desk orders, locks and withdrawals |
| The yes or no: enough was locked | By how much |
| Every conversion between normal and encrypted tokens, with its amount | |

Who can open the amount in a call: the caller, one wallet the caller may choose for it, which can also publish it, and Zama, if enough holders of its key work together or if it changes its contracts. Our server cannot.

People can often narrow a hidden amount down. [PRIVACY.md](PRIVACY.md) goes through every step, who can read what, and the known ways to guess.

## Where Zama is used

A normal lock shows the amount. A proof made once says what was true at that moment. Here the contract keeps working with the encrypted amount for the whole call.

| Where | What |
| --- | --- |
| [CallVault.sol](contracts/src/CallVault.sol), `onConfidentialTransferReceived` | `FHE.ge` compares the hidden amount with the minimum, `FHE.select` keeps all or nothing, `FHE.div` sets the 20%. `FHE.makePubliclyDecryptable` opens one boolean, the only value this contract makes public. |
| `CallVault.finalize` | `FHE.checkSignatures` accepts only Zama's signed answer for this call. |
| `CallVault.withdraw` | `FHE.fromExternal`, `FHE.le` and `FHE.select` check a hidden request against the hidden rest. |
| `CallVault.allowViewer` | `FHE.allow` lets one chosen wallet read the amount, once per call. |
| [ConfidentialToken.sol](contracts/src/ConfidentialToken.sol) | The encrypted version of a token: OpenZeppelin's ERC-7984 wrapper, without an owner. |
| [PrivateDesk.sol](contracts/src/PrivateDesk.sol) | `FHE.mulDiv` prices a hidden order in Zama's encrypted test USDC. |
| [zama.js](web/src/zama.js) | Encrypts and decrypts in the browser with `@zama-fhe/sdk`. |
| [finalizer.js](server/finalizer.js) | Fetches the signed yes or no and posts it. |

## Where Four.meme OpenFour is used

- **Which tokens count.** [OpenFourMarket.sol](contracts/src/OpenFourMarket.sol) asks the OpenFour Core about a token. Only the plain template on the Bonding V1 preset passes. Tax tokens are refused. [ConfidentialTokenFactory.sol](contracts/src/ConfidentialTokenFactory.sol) then makes one encrypted version of it, and takes the supply and the creator from OpenFour.
- **The price.** The same contract reads the spot price from the bonding curve, and from the PancakeSwap V2 pair after the token leaves the curve. [PriceFeed.sol](contracts/src/PriceFeed.sol) keeps 30 minutes of it for the desk.
- **The test tokens come from our own fork.** Creating a token on the official OpenFour testnet contracts needs a signature from their signer. So we deployed a second set on BSC testnet with the fork kit in [openfour-docs](https://github.com/four-meme-community/openfour-docs). It points at the official implementations that are already on this chain. We own this fork and created $PLUM, $KITE and $LANT on it. They are not listed on four.meme. Source commit and the addresses of the fork: [openfour-97.json](deployments/openfour-97.json).
- **The official contracts are tested too.** [ForkE2E.t.sol](contracts/test/ForkE2E.t.sol) runs the whole product against the official testnet Core, on a local fork where it replaces the signer.

## Contracts

The second column is the path in [deployments/97.json](deployments/97.json), the file that the code reads. The last one opens the source that Sourcify compared with the contract on the chain, an exact match for each.

<!-- addresses:start -->
| Contract | Path | Address on BSC testnet | Source |
| --- | --- | --- | --- |
| CallVault | `vault.address` | [0x11052Ccd3ACf3b9db1fdfbf6338e4D1C392aDABE](https://testnet.bscscan.com/address/0x11052Ccd3ACf3b9db1fdfbf6338e4D1C392aDABE) | [Sourcify](https://repo.sourcify.dev/97/0x11052Ccd3ACf3b9db1fdfbf6338e4D1C392aDABE) |
| ConfidentialTokenFactory | `factory.address` | [0x55d6048EAb9087F8777b6eF26DdDD47e6c082e45](https://testnet.bscscan.com/address/0x55d6048EAb9087F8777b6eF26DdDD47e6c082e45) | [Sourcify](https://repo.sourcify.dev/97/0x55d6048EAb9087F8777b6eF26DdDD47e6c082e45) |
| ConfidentialToken, encrypted $PLUM | `cToken.address` | [0xc73A02F74E1408b6D25A9fEFd842064Ce167bB71](https://testnet.bscscan.com/address/0xc73A02F74E1408b6D25A9fEFd842064Ce167bB71) | [Sourcify](https://repo.sourcify.dev/97/0xc73A02F74E1408b6D25A9fEFd842064Ce167bB71) |
| PrivateDesk | `desk.address` | [0x0D9819F310B9306F086f5B7Ce3B93c3FEA3BcB89](https://testnet.bscscan.com/address/0x0D9819F310B9306F086f5B7Ce3B93c3FEA3BcB89) | [Sourcify](https://repo.sourcify.dev/97/0x0D9819F310B9306F086f5B7Ce3B93c3FEA3BcB89) |
| PriceFeed | `feed.address` | [0x3cE4A1C3c40F334F7E99de9F973Fbd1d97Dd4402](https://testnet.bscscan.com/address/0x3cE4A1C3c40F334F7E99de9F973Fbd1d97Dd4402) | [Sourcify](https://repo.sourcify.dev/97/0x3cE4A1C3c40F334F7E99de9F973Fbd1d97Dd4402) |
| OpenFourMarket | `market.address` | [0xd0FC6d053fD4b0680dCcf7520598B320c9224EF9](https://testnet.bscscan.com/address/0xd0FC6d053fD4b0680dCcf7520598B320c9224EF9) | [Sourcify](https://repo.sourcify.dev/97/0xd0FC6d053fD4b0680dCcf7520598B320c9224EF9) |
| $PLUM, our test token | `token.address` | [0x0124B3eA4e325beaF0470B5592864a432964785D](https://testnet.bscscan.com/address/0x0124B3eA4e325beaF0470B5592864a432964785D) | |
| OpenFour Core, our fork | `market.args.0` | [0x9a2E5b328387Ab883b51c93503bDa59a8d611517](https://testnet.bscscan.com/address/0x9a2E5b328387Ab883b51c93503bDa59a8d611517) | |
| USDCMock, test USDC that anyone can mint | `market.args.2` | [0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC](https://testnet.bscscan.com/address/0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC) | |
| cUSDCMock, Zama's encrypted test USDC | `desk.args.2` | [0xbD875FBC6048461f703691793049Da082CeF9e78](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) | [Sourcify](https://repo.sourcify.dev/97/0xbD875FBC6048461f703691793049Da082CeF9e78) |
<!-- addresses:end -->

Our other two test tokens are only used in example calls. $KITE is 0x0327154bad4Ea81424530FA9829074f3BC5f04fe, encrypted 0x4a2Fc19f57949355bc940B3d785958c3CC943B68. $LANT is 0x06Fd65d0af3C358B9871c0AE4a872dC2AAdE013c, encrypted 0x051900E58B8249C98286C630bEd925cb06a2eAfd.

## Run it

You need Node 24. For the contracts also Foundry, we used 1.7.1.

```sh
npm ci
npm run server      # the API on http://127.0.0.1:8850
npm run dev         # the site on http://127.0.0.1:5190
```

No key is needed to look around. Without keys the server only reads the chain: it posts no answers and writes no price samples, so the desk pauses when nobody else writes one. [.env.example](.env.example) lists every setting.

```sh
npm test            # rules, server, link previews and wallet errors
cd contracts
npm ci
forge test          # the contracts
```

[TESTING.md](TESTING.md) has the fork test and what ran on the real testnet.

This is how we deploy and look after our own set. For a set of your own, put five testnet keys in `.env` as in [.env.example](.env.example), get test BNB for the DEPLOYER wallet, run `npm ci` and `forge build` in `contracts`, and start with `--fresh`. It makes six new contracts around our $PLUM, buys 14,500,000 $PLUM for two desk orders and for trials, and writes the new addresses to [deployments/97.json](deployments/97.json). New tokens on our OpenFour fork need our signer.

| Command | What it does |
| --- | --- |
| `node scripts/00-preflight.mjs` | Checks the wallets and Zama's contracts. |
| `node scripts/01-deploy.mjs` | Fills up the desk to 2 buy orders, or to another number with `--orders 60`, and the gas of the small wallets. With `--fresh` it first makes six new contracts and keeps the token. Every token it buys moves the price that all desks for $PLUM use, so buy few. |
| `node scripts/02-verify.mjs` | Publishes the source code on Sourcify. |
| `node scripts/refresh-fhe-key.mjs` | Copies Zama's public key to our site, after checking it against Zama's contract. Only needed when Zama changes the key. |

## Structure

| Folder | What is in it |
| --- | --- |
| [contracts/](contracts) | The six contracts and their tests. |
| [server/](server) | Reads the chain, posts Zama's answers, writes price samples, sends notices, checks posts on X. |
| [shared/](shared) | The rules for status, range and X links that the pages, the server and the previews use together. |
| [api/](api) | Two Vercel functions: the call page with its link preview, and the preview picture. |
| [web/](web) | The pages, plain JavaScript built with Vite. |
| [scripts/](scripts) | Deployment, the local site, and trial runs on the testnet. |
| [deployments/](deployments) | The addresses. |

The call page reads status, minimum and times from the chain on every visit. Our server adds the list of calls, the history, the range and the X account.

The pages and the two functions run on Vercel. The API, https://stillholding-api.moonshiftlabs.xyz, and the two gas wallets run on one server of ours.

## Team

One person: Kei, who does everything, from the idea and the contracts to the server, the website and the tests.

## Built with

- [Zama](https://docs.zama.org): `@zama-fhe/sdk`, `@fhevm/solidity` and `@fhevm/forge`, BSD-3-Clause-Clear
- [OpenZeppelin](https://github.com/OpenZeppelin/openzeppelin-confidential-contracts): contracts and confidential contracts, MIT
- `viem`, `vite`, `encrypted-types` and `@noble/hashes`, MIT. `web-push` and `@resvg/resvg-js`, MPL-2.0. `forge-std`, Apache-2.0 or MIT
- [OpenFour](https://github.com/four-meme-community/openfour-docs) by Four.meme: [IOpenFour.sol](contracts/src/interfaces/IOpenFour.sol) is written from its published function signatures
- The licence texts of everything inside the built pages: [licences.txt](web/public/licences.txt)
- The typeface Special Gothic, [SIL Open Font License](web/public/fonts/OFL.txt)

Our own code is under the [MIT License](LICENSE).
