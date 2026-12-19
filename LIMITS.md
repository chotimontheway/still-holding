# Limits

What a call does not prove, what can go wrong, and what is missing before real money. What people can work out about a hidden amount is in [PRIVACY.md](PRIVACY.md).

## What a kept call does not prove

- **Other wallets.** A caller can hold, buy or sell the same token somewhere else, and even sell to followers from there. A call covers only the tokens locked here.
- **A side deal.** Somebody can sell the whole wallet, or bet against the token in another place. The call page marks a wallet that is a contract, because it can change its owner.
- **Cheap promises.** 0.01% of a token worth little costs almost nothing. So we show what the minimum was worth when it was locked, at the lowest price around that time.
- **Calls that failed quietly.** We list the broken calls of a wallet next to the kept ones. But a caller can use several wallets.
- **A good token.** A kept call says nothing about the price, and it is not advice to buy. Anyone can make an encrypted version of a plain OpenFour token with a copied name. Every call page shows the full token address.

## Who has power

- **We, over our contracts: none.** The six contracts have no owner, no upgrade and no pause. This also means that a bug cannot be fixed in place.
- **Zama.** It can pause its access list, block an address, switch on a list of allowed users for its computation, or upgrade its contracts. The first three can stop locks and withdrawals, also after the deadline. An upgrade can change who reads a value and which signatures count. Our calls use the access list at `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` and the signature check at `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB`.
- **The owner of the encrypted test USDC.** Also Zama. It can upgrade the token, pause it, block addresses and add readers of its amounts. The desk depends on it, locks do not.
- **OpenFour.** The owner of the launchpad contracts can replace the curve and vault modules. That can bend the price at the desk and, before a token leaves the curve, stop it from moving in and out of its encrypted version. For the fork that our test tokens come from, that owner is us.
- **Our server.** It cannot open, change or stop a call. It can be late, down, or wrong about what only it knows: the list of calls, the history, the range, notices and X accounts.
- **Vercel.** It hosts the pages. When it is down the site is too, and it could serve a changed page. The contracts work without the site.

## When something fails

- **No answer from Zama.** Without an answer within 24 hours a call never opens, and the caller can take everything back.
- **Zama's relayer is down.** Taking out a part needs it. Taking out everything after the end does not.
- **Tokens sent to the vault the wrong way.** Only `confidentialTransferAndCall` makes a call. Encrypted tokens sent with a plain transfer are lost. The website never does that.

## The private desk

The desk is a demonstration with a small stock that we put there. It is not ready for real money. A loss is limited by its public budgets, and nobody, also not us, can take the stock out again.

- **A move that nobody sampled yet.** The desk learns about a price move from samples. Our server looks every 30 seconds and writes an extra one when the price has left the last range by more than 2%. Until then somebody can push the price back for one transaction, trade at the old price and undo the push. The 5% check does not stop this, because it sees the pushed price. Without any sample the desk pauses after 15 minutes.
- **A lasting pump.** Somebody can buy the price of a thin token up, hold it there for about 20 minutes and sell to the desk at that price. No rule about samples stops this.
- **A nuisance.** Anyone can push the price for a moment and write a sample. One odd sample can pause one side of the desk for about 15 minutes.
- **Used up orders.** The real amount is hidden, so every order counts as if it took the most it could. Somebody can use up the orders with empty ones. Each costs the order fee, and a wallet has 5 orders a day.

## X accounts

- **What is checked.** The post must hold the whole line "This is my call:" with the code of the call, and the calling wallet signs the address of the post. Nobody can claim the call of another wallet. But somebody who quotes the whole line in their own post can be linked to the call by its caller.
- **You trust our server for it.** Everyone can open the post and compare the code. The signature is checked by our server and not published, and a new database starts without links.
- **A name, not an account number.** X's public embed service gives us only the handle. We read linked posts again about once a day, follow a changed name and say when a post is gone. We cannot see that an account was sold.
- **Late links do not count.** A link counts only within 24 hours after the lock, in the first half of the time, and before an exit is announced. So nobody can wait and link only the calls that went well.

## Misuse

- **Selling to followers.** A caller can lock a little and sell a lot from another wallet. That is why every page says "at least", shows the worth of the minimum when it is known, and shows an announced exit.
- **Hiding money.** Amounts are hidden, wallets are not. There is no mixing.

## Needed before mainnet

1. An audit of the contracts by somebody else.
2. A desk price that a thin market cannot bend and that does not depend on one sampler, or no desk at all. Locking works without it.
3. The official OpenFour contracts instead of our fork, and a real encrypted USDC. Core, exchange factory and USDC are constructor arguments. The Zama package we use has settings for BSC mainnet, but we have not run there.
4. More than one service that posts Zama's answers. Anyone may post them already.
5. X links that everybody can check, with the signature published.
6. Our own access to a BSC node. The pages and the server use a free public one. It forgets old blocks after about 75 minutes, so the server asks a second free one about those.
7. Gas wallets that are filled up without us. When the one for price samples is empty, the desk pauses. Locks go on.
