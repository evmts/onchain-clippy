# Why BeforeYouSign works this way

Research and decisions from 28 December 2026. Sources were read that day. Recheck them before relying on them.

## The problem

People see a permission as a harmless step because the preview shows no money moving.

| Evidence | Source |
| --- | --- |
| Permit and Permit2 signatures were 38% of losses in the largest 2025 phishing cases. All phishing losses that year were $83.85M from 106,106 victims, down 83% from 2024. | [Scam Sniffer](https://drops.scamsniffer.io/scam-sniffer-2025-crypto-phishing-losses-fall-83-to-84-million/), January 2026. The share covers 11 cases above $1M, not all losses. |
| Old approvals are drained when the approved contract is exploited later. LI.FI lost $11.6M from 156 wallets with unlimited approvals. | [Cointelegraph on LI.FI’s report](https://cointelegraph.com/news/lifi-releases-incident-report-following-hack), July 2024 |
| 60% of ERC-20 approvals were unlimited, and 3 of 31 interfaces explained what an approval is. | [Wang et al.](https://arxiv.org/abs/2207.01790), data to July 2021 |
| In a study of 364 people, suggesting a spending cap raised the number who set one. People “focus on transaction outcomes while overlooking approval details.” | [Guan et al., USENIX Security 2026](https://www.usenix.org/conference/usenixsecurity26/presentation/guan) |
| In a study of 128 people, a prototype that decoded what a signature means led to “higher accuracy in identifying risky signatures” than the usual wallet screen. | [Qin and Duan](https://arxiv.org/abs/2601.16751), 2026, abstract only |

The spending cap finding decided the design. People look at outcomes, so we show the permission **as an outcome**. A smaller cap changes behavior more than a warning, so the smaller request is on the page and can be run.

## What exists

| Product | What it says about an approval | What it leaves out |
| --- | --- | --- |
| [MetaMask](https://github.com/MetaMask/metamask-extension/blob/main/ui/pages/confirmations/components/confirm/info/approve/approve-static-simulation/approve-static-simulation.tsx) | The cap, “Unlimited” above a threshold, an edit button and Permit2 expiry | That future deposits are covered |
| [Rabby](https://github.com/RabbyHub/Rabby/blob/develop/src/ui/views/Approval/components/Actions/TokenApprove.tsx) | Amount, balance, spender and both Permit2 deadlines | That it stays until switched off |
| [Revoke.cash](https://github.com/RevokeCash/revoke.cash/blob/master/packages/core/lib/allowances/index.ts) | Value at risk: the smaller of balance and allowance | Deposits that arrive later. Its signature cancelling was [removed](https://github.com/RevokeCash/revoke.cash/pull/316) |
| [Blockaid](https://cdn.jsdelivr.net/npm/@blockaid/client@1.2.0/resources/evm/transaction.d.ts) | Dollar exposure and a verdict | Time, and what to do next |
| [Tenderly](https://docs.tenderly.co/simulations/guides/mint-approve-transfer-bundle) | A developer guide that runs approve and withdraw in one block | Time, switching off and an explanation |

We looked for a product that runs the later withdrawal, after time passes and new tokens arrive, and found none. That search did not cover every wallet’s closed source.

Several warning products ended or were absorbed: [Harpie](https://www.theblock.co/news/business/2025-03-27-coinbase-web3-security-shop-harpie-announces-shutdown-348421) closed because it had no sustainable model, [Wallet Guard](https://www.walletguard.app/blog/wallet-guard-sunset-notice) went into MetaMask and [Blowfish](https://phantom.com/learn/blog/phantom-acquires-blowfish) into Phantom. A free standalone extension is a poor business. This is built as a page, a command and a library that a wallet or app can embed.

## Decisions

**Run the consequence.** Text that says “unlimited” is an interpretation. A withdrawal that succeeded is evidence.

**Withdraw as the spender, directly on the token.** Simulations can be fooled by a contract that [detects them](https://tenderly.co/blog/how-to-protect-wallet-users-from-the-red-pill-attack/). We never run the spender’s code, so only the token could cheat, and we measure balances.

**One simulation method, no dependency.** `eth_simulateV1` runs several blocks with changed times in one call. It worked on 28 December on dRPC, PublicNode, Reth’s public node and MEV Blocker for Ethereum, and on public Base and Arbitrum nodes. Optimism’s public node returned an error. The first plan was to run Tevm in the page. `tevm@1.0.0-rc.153` installs 689 MB and fails to import on Node 24, because `@evmts/zevm` 0.0.0 expects an `EOFContainer` export that `@ethereumjs/evm` 10.2.0 does not have. The default `npm install tevm` fails the same way. Any EIP-1193 provider can be the engine, so Tevm can serve this when that is fixed.

**Give every call its own gas.** USDT burns all the gas it is given when it refuses a transfer. Nodes share one block of gas between calls that set no limit, so the first version failed on USDT. We then ran an unlimited approval of 20 widely used Ethereum tokens. Eighteen replayed in full. MKR and BNB had no recent transfer to borrow a payment from, and the report said so.

**“Unlimited” means at least every token in existence.** UNI’s largest limit is 2^96−1 and USDC’s is 2^256−1. Comparing with total supply covers both.

**Never say safe.** There is no green tick, no score and no brand list. Unknown requests are named and exit with their own code. A false alarm has a cost too: MetaMask users [report](https://github.com/MetaMask/metamask-extension/issues/32721) warnings that “make no sense”.

**The spender’s address, not its name.** A token picks its own symbol and a phishing site picks its own name. Token text is shown with its address and with control characters removed.

## What came from earlier work

| Earlier project | Kept | Dropped |
| --- | --- | --- |
| [Onchain Clippy](../README.md) | Explain the request before signing. Leave the page’s wallet alone. Refuse amounts that lost precision. | The assistant character, the trusted-hardware node, and AI-written safety advice that nothing checked |
| [Tevm simulation proof of concept](https://github.com/evmts/tevm-simulation-poc) | Measure balances, not event labels. Read limits before and after. | A fixed list of known contracts |
| Aomi demo and Tevm Studio | An example that runs on the first visit | A workflow editor |

## Grade

**A−, against an A bar.** What it explains is ahead of every product above, it runs on real tokens, and it is one file. Three things hold it back:

1. **Nobody outside the project has used it.** No study shows that the replay changes a decision. The test to run: show 20 people the same permit in their own wallet and here, then ask what the spender can do next month.
2. **You have to paste.** The request should arrive from the wallet. The library works inside one, but no wallet uses it yet. A web page cannot borrow the wallet’s connection either: [MetaMask](https://github.com/MetaMask/metamask-extension/blob/main/app/scripts/controllers/permissions/specifications.ts) and [Rabby](https://github.com/RabbyHub/Rabby/blob/develop/src/constant/index.ts) list the methods a page may call, and `eth_simulateV1` is not on either list.
3. **It does not know who the spender is.** It says whether an address is a contract, not whose.
