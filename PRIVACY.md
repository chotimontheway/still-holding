# Privacy

Still Holding hides amounts. It does not hide wallets, tokens, times or the fact that something happened.

## Step by step

| Step | Everyone sees | Hidden | Who can read the hidden part | What can be worked out |
| --- | --- | --- | --- | --- |
| Convert to encrypted | Wallet, token, amount | Nothing | Everyone | The most this wallet can have, as long as nobody sends it encrypted tokens |
| Buy at the private desk | Wallet, price, time | Amounts paid and received | The buyer | At most 0.5% of the supply per order, and no more than the wallet's encrypted USDC can pay for |
| Lock | Wallet, token, minimum, deadline, notice | Amount | The caller | Not more than the wallet could have |
| The call opens | One yes | Amount | The caller | At least 1.25 times the minimum was locked |
| The call does not open | One no | Amount | The caller | Less than 1.25 times the minimum was sent, or more than the wallet had |
| Take out up to 20% | That a request was made | Amount, also when it was 0 | The caller | Nothing yet, see "Five times" below |
| Let one wallet read | Which wallet | Amount | The caller and that wallet | That wallet can publish it |
| Announce an exit | That it happened, and when everything can leave | Amount | The caller | Nothing about the amount |
| Take out everything | That a request was made | Amount | The caller | Nothing about the amount |
| Sell at the private desk | Wallet, price, time | Amounts sold and received | The seller | At most 0.5% of the supply per order |
| Convert back to normal | Wallet, token, amount | Nothing | Everyone | What came in, less what went out |

"Who can read" leaves out two parties with more power: Zama's key holders, and for encrypted USDC the owner of that token. See "Who you trust".

## Ways to guess a hidden amount

1. **Five times the withdrawal.** A caller takes out the full 20% early and converts it back to normal tokens. That shows the number, and five times that number is what was locked. The contract cannot stop this. The page says it before the withdrawal, and suggests the desk or keeping the tokens encrypted. The desk only helps while the USDC stays encrypted. Its price is public, so converting that USDC back shows nearly the same number.
2. **The most the wallet could have.** Conversions are public and desk orders have a limit. We add them up and show the result as the upper end of the range on the call page ([range.js](shared/range.js)). A caller who converts just enough for one call and locks all of it gives the number away. The page warns before the lock when the amount or the minimum comes close.
3. **All encrypted tokens together.** The encrypted version of a token holds the normal tokens in public. No lock can be larger than that total. For a token that few people converted, it says a lot, also when the tokens came from another wallet.
4. **Several tries.** Every call gives one yes or no. Somebody who tries 0.5% with the same tokens, fails, and then passes at 0.1%, shows that the amount is between the two. The page checks the amount in the browser first, so it does not send a lock that would fail.
5. **The chosen level.** Most people will pick the highest minimum they can meet. A promise of 0.1% then hints at less than 0.625%, which is 1.25 times the next level.
6. **Afterwards.** A caller who takes out everything at the end and converts it all back shows the amount then.
7. **The chosen viewer.** The viewer can read the amount of that moment for good, and can let Zama open it for everyone. Our test `test_viewer_readsOnce_andCanPublishForever` in [CallVault.t.sol](contracts/test/CallVault.t.sol) does exactly that. Later amounts stay closed to the viewer.
8. **The caller.** Nothing stops a caller from publishing the own amount, with proof.
9. **Ties between wallets.** Encrypted transfers show sender and receiver. An X account linked to a wallet is shown with every call of that wallet.

## Who you trust

- **Zama's key holders.** The key is split between several parties. Enough of them together could read every amount, also old ones. On this testnet an answer counts with 7 signatures out of 13 (read on 2026-12-18), so that many could also sign a false yes or no.
- **Zama's upgrade power.** Zama can upgrade the contracts that decide who may read a value and which signatures count.
- **The owner of the encrypted test USDC.** This is Zama too. It can add readers of the USDC amounts, and so of the sizes of desk orders. Our encrypted tokens have no owner and no such function.
- **The website.** Encryption happens in code that we serve. A changed page could read what you type. The code is here to compare, and the headers in [vercel.json](vercel.json) limit which hosts a page may contact.

## Where data goes

| To | What |
| --- | --- |
| Your browser | Typed and decrypted amounts stay in the memory of the tab. It saves drafts without amounts, transaction hashes, followed calls, which wallet app you used last, and for 7 days the permission to read your own numbers. |
| Vercel, which hosts the pages | Which pages and calls you open. |
| Zama's relayer | The encrypted input, and requests to decrypt, signed by your wallet. The results come back encrypted for your browser. |
| The public RPC nodes | What the page reads from BNB testnet, and from Ethereum Sepolia, where it checks the key of Zama. Both are run by PublicNode. Your wallet sends transactions through its own node. |
| Our server | Wallet addresses that you open or lock with, words you type into a search, the numbers of the calls that you open or follow, X post links with your signature, and the push address of your browser when you turn on notices. That address is stored together with the calls you follow. The pages never send it a hidden amount, and its [database](server/store.js) has no field for one. |
| The push service of your browser | Only with notices on: that our server sent you one, encrypted for your browser. |
| X | Our server asks X about a post that a caller links. X does not learn who looks at a call. |

Vercel, the RPC nodes, Zama's relayer and our server also see your IP address, as every host does. Our server keeps it in memory for a minute to limit requests. It writes no access log and no visitor address to disk.

Privacy is tested: the same public story is played twice with different secret amounts, and every event, return value and main public getter must match. See [TESTING.md](TESTING.md).
