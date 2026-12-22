# Testing

## Run the tests

You need Node 24 and Foundry. We used Foundry 1.7.1.

```sh
npm ci
npm test                                # shared rules, server, link previews, wallet errors

cd contracts
npm ci
forge test                              # the contracts, with Zama's own test contracts
FOUNDRY_PROFILE=fork forge test         # the whole product on a fork of BSC testnet, 2 to 3 minutes
```

Last run: `npm test` 116 of 116 on 2026-12-22 (UTC), `forge test` 50 of 50 and the fork test 1 of 1 on 2026-12-19 (UTC).

The fork test reads a free public node, which sometimes drops a request. When it stops with "failed to get storage", run it again, or put another node into [foundry.toml](contracts/foundry.toml).

## What they cover

| Tests | Cover |
| --- | --- |
| [CallVault.t.sol](contracts/test/CallVault.t.sol) | The life of a call, the exact minimum, the 20% rule, the exit, the 24 hour window, forged and reused answers, strangers, the one viewer. |
| [Privacy.t.sol](contracts/test/Privacy.t.sol) | The same story with two sets of secret amounts. Every event, return value, refusal and the main public getters must match. A second test proves that the recorder notices a difference. |
| [VaultAccounting.t.sol](contracts/test/VaultAccounting.t.sol) | Random histories of two callers. The vault always holds what it owes. |
| [Supply.t.sol](contracts/test/Supply.t.sol) | All five levels at very small and very large supplies. |
| [PrivateDesk.t.sol](contracts/test/PrivateDesk.t.sol) | Prices, limits, reentrancy, and pushes of the price up, down and back to an old sample. |
| [OpenFour.t.sol](contracts/test/OpenFour.t.sol) | Which tokens are accepted, and the price on the curve and after it. |
| [ForkE2E.t.sol](contracts/test/ForkE2E.t.sol) | On a local fork of the real testnet: a token from the official OpenFour Core, desk, lock, answer, withdrawal, exit, and the move to PancakeSwap. The test replaces OpenFour's signer, and Zama's answers are made by its test kit. |
| [shared/](shared) | Status, range, amounts and X codes. |
| [server/](server) | The whole life of a call on a fake chain, gaps and restarts, a node that forgets old blocks, late answers, price samples, notices, limits, X links and who they refuse. |
| [web/src/](web/src) | What a visitor reads when a wallet or the node fails, and a transaction that was cancelled, sped up or lost. |
| [api.test.js](api/_lib/api.test.js) | The call page and its picture, also when the chain or our server is down. Nothing unconfirmed may look held. |

## On the real testnet

These transactions ran on 2026-12-18 (UTC) against the contracts in the [README](README.md#contracts), with Zama's real contracts and relayer.

<!-- transactions:start -->
| What was shown | Gas | Transaction |
| --- | --- | --- |
| $PLUM is created on our OpenFour fork | 3,048,718 | [0x0a0d17086ad49b25e188b244e2cf1c3dfdc0bdb50d30932312f8d62f012cb449](https://testnet.bscscan.com/tx/0x0a0d17086ad49b25e188b244e2cf1c3dfdc0bdb50d30932312f8d62f012cb449) |
| Its encrypted version is created | 2,443,506 | [0x2b9251298a14c1f7f33edf40c35fe65c2c1234a986991f2fb40c9afc94f55c05](https://testnet.bscscan.com/tx/0x2b9251298a14c1f7f33edf40c35fe65c2c1234a986991f2fb40c9afc94f55c05) |
| Normal tokens are converted, amount public | 366,638 | [0x11e6ef19abd4549c7fbd51470f50e341282bdbf3bfe626300d379ab4ee33ae9c](https://testnet.bscscan.com/tx/0x11e6ef19abd4549c7fbd51470f50e341282bdbf3bfe626300d379ab4ee33ae9c) |
| A lock with enough | 1,314,609 | [0x5333e29a2e607510e161fe6a649ed36b777076aa94a629feedc93027d0cf3792](https://testnet.bscscan.com/tx/0x5333e29a2e607510e161fe6a649ed36b777076aa94a629feedc93027d0cf3792) |
| Zama's signed yes opens the call, posted by a wallet that is not our server's | 404,509 | [0x7f96c330c68c4e753cf16043de89af8a3ebbea69ac73acaed2369b2d0d8e4f84](https://testnet.bscscan.com/tx/0x7f96c330c68c4e753cf16043de89af8a3ebbea69ac73acaed2369b2d0d8e4f84) |
| A yes that our server posted by itself | 404,533 | [0xf3a754fea12c7d88b323e51975d0d218ae23bf13071ba2a948b1791eecb2d407](https://testnet.bscscan.com/tx/0xf3a754fea12c7d88b323e51975d0d218ae23bf13071ba2a948b1791eecb2d407) |
| A lock with too little, the tokens go back at once | 1,314,597 | [0xa43c0213afa2e005f197fda61d44339befad378900f80a3e786a138f561caecf](https://testnet.bscscan.com/tx/0xa43c0213afa2e005f197fda61d44339befad378900f80a3e786a138f561caecf) |
| Zama's signed no, the call does not open | 404,487 | [0x2f3c3177412091454058af9acc5ab99283da0d4294a019d3d41064081fa11f75](https://testnet.bscscan.com/tx/0x2f3c3177412091454058af9acc5ab99283da0d4294a019d3d41064081fa11f75) |
| A withdrawal above the 20% moves 0 | 794,538 | [0x90950fc3f4b563095a775084598bc1a6061f14eba4241fa9544c1e6b90533baf](https://testnet.bscscan.com/tx/0x90950fc3f4b563095a775084598bc1a6061f14eba4241fa9544c1e6b90533baf) |
| A withdrawal inside the 20% moves the amount | 794,550 | [0xc6736276beb549f8cf60e068c8627cc74412ff86d93632f228c6b15f7bd3a98c](https://testnet.bscscan.com/tx/0xc6736276beb549f8cf60e068c8627cc74412ff86d93632f228c6b15f7bd3a98c) |
| One wallet may read the amount | 88,045 | [0x8e1db446c3add77cb6a8091894ac21f24e2b0220a77a4c1f2787244adfff6d20](https://testnet.bscscan.com/tx/0x8e1db446c3add77cb6a8091894ac21f24e2b0220a77a4c1f2787244adfff6d20) |
| The exit is announced | 30,959 | [0x5b5091ef0b32308139dbad14e41689037a239609f62f4f34fed20094f167d5d8](https://testnet.bscscan.com/tx/0x5b5091ef0b32308139dbad14e41689037a239609f62f4f34fed20094f167d5d8) |
| After the notice everything leaves, the call is broken | 482,651 | [0xd5577e9d3d4f13f9710431f5fa9f8f39df406a157a2f32ebd432e017f83d5096](https://testnet.bscscan.com/tx/0xd5577e9d3d4f13f9710431f5fa9f8f39df406a157a2f32ebd432e017f83d5096) |
| A buy at the private desk | 1,130,379 | [0xd1272bb6a79756cd2a85a8bcbf66cedc846cff9ccb56d78f91aa765616489c1e](https://testnet.bscscan.com/tx/0xd1272bb6a79756cd2a85a8bcbf66cedc846cff9ccb56d78f91aa765616489c1e) |
| A buy above the order limit moves 0 | 1,130,367 | [0x0a475bb232523249836f56ba9eb811642481b2b3294662bb825e558b1dc250b4](https://testnet.bscscan.com/tx/0x0a475bb232523249836f56ba9eb811642481b2b3294662bb825e558b1dc250b4) |
| A sale at the private desk | 1,131,475 | [0x4239613c942bd0eb487ee79df6e63bc8b8988efe723faea6174aabcf37f7a5e4](https://testnet.bscscan.com/tx/0x4239613c942bd0eb487ee79df6e63bc8b8988efe723faea6174aabcf37f7a5e4) |
| Converting back, first part: the request | 556,655 | [0x42a14e4d0eacadba86d49456b331feb8e851d8c12f97fb8461f7943c6893e5c7](https://testnet.bscscan.com/tx/0x42a14e4d0eacadba86d49456b331feb8e851d8c12f97fb8461f7943c6893e5c7) |
| Converting back, second part: the normal tokens arrive | 393,326 | [0xac4d47e113f7b2b44307484b75be234e16c84667632121183058579aa95cdb97](https://testnet.bscscan.com/tx/0xac4d47e113f7b2b44307484b75be234e16c84667632121183058579aa95cdb97) |
<!-- transactions:end -->

In three pairs above (lock with enough and too little, withdrawal inside and above the 20%, buy inside and above the limit) the gas is the same once the cost of the input data is taken off. The difference of 12 gas is one zero byte in the encrypted input. We compared one pair of each, and the privacy test does not compare gas.

An explorer cannot show that a request moved 0. [lock.mjs](scripts/trial/lock.mjs) and [desk.mjs](scripts/trial/desk.mjs) check it by decrypting with the caller's own wallet. Both send transactions, need keys in `.env`, and need `forge build` in `contracts` first.

Over the first 10 calls that opened there, the answer was on the chain 8 to 13 seconds after the lock. On the first deployment it was 9 to 42 seconds over 12 calls.

Before it went online, the website was walked through in headless Chrome at 320, 390, 768 and 1440 pixels, light and dark.

On the live site we did it again on 2026-12-19 (UTC), in headless Chrome with a test wallet, not a real wallet extension: every page at 390 and 1440 pixels, light and dark, and all call pages compared with the chain. On the same site the test wallet switched networks, locked [call 11](https://stillholding.moonshiftlabs.xyz/c/11) and [call 12](https://stillholding.moonshiftlabs.xyz/c/12), bought at the desk, read its own amounts, took out a part, and refused each signature once. Our server posted the two answers 9 and 8 seconds after the locks.

On 2026-12-22, after the last round of fixes, the same kind of test wallet locked [call 15](https://stillholding.moonshiftlabs.xyz/c/15) on the live site ([transaction](https://testnet.bscscan.com/tx/0xc386261854f49705274a5afe05fae1fb103d4377073a52c9790b8832acc351e6)), read its own amount on the call page and [bought at the desk](https://testnet.bscscan.com/tx/0xa04645eea04136a84925762b839236e4b02e8f7ee5d72a5650738750f1d680c9). The pages logged no error.

Four calls have reached their end on the real chain. [Call 1](https://stillholding.moonshiftlabs.xyz/c/1), [call 5](https://stillholding.moonshiftlabs.xyz/c/5), [call 11](https://stillholding.moonshiftlabs.xyz/c/11) and [call 12](https://stillholding.moonshiftlabs.xyz/c/12) were locked for 24 hours, the minimum stayed locked until the deadline, and on 2026-12-20 (UTC) the contract and the site showed them as kept.

## Not tested

- Taking tokens back after 24 hours without an answer, on the real chain. It needs Zama to be silent for a day. The contract tests cover it.
- A token that leaves the curve, on the real chain. It ran only on the local fork.
- Linking an X account with a real post. The reader was tried on a public post, the rest ran with stand-ins.
- A notice on a real screen. Google's push service accepted one, and the service worker of the site received one.
- Real phones, Safari, Firefox and a real wallet extension.
- Whether timing says something about a hidden amount.
- Many users at the same time.
- The contracts by an outside auditor.
