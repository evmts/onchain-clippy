# BeforeYouSign

See what a token permission allows, now and later, before you sign it.

A wallet preview shows what moves today. A token approval moves nothing today, so the preview looks harmless. BeforeYouSign runs the request, then runs what the request allows: the withdrawal right after you sign, another one after a payment arrives a year later (or just before the permission ends), and one more after you switch the permission off.

![The page shows a permit signature: the spender takes the balance now, a year later, and after the limit was set to zero](page/screenshot.png)

The same result from the command line:

```
0x9e5b…9051 can take all your USDC, now and whenever more arrives.

We ran it. Nothing was sent.

  ● Right after you sign
    0x9e5b…9051 took 1,343.59 USDC.

  ● 28 December 2027. You receive 1,343.59 USDC
    0x9e5b…9051 took 1,343.59 USDC.

  ● You switch it off before the signature is used
    They used it anyway. 0x9e5b…9051 took 1,343.59 USDC.

  ○ You switch it off after it is used
    Refused. Nothing was taken.
```

## Try it

**Page.** Download [`beforeyousign.html`](beforeyousign.html) and open it. It is one file with no dependencies. It opens on a recorded result and contacts nobody until you run something.

**Command line.** You need Node 22.18 or later. There is nothing to install.

```sh
git clone https://github.com/evmts/onchain-clippy.git
cd onchain-clippy/beforeyousign
node src/cli.js --example permit
```

To explain your own request, copy it from your wallet and pass it in:

```sh
node src/cli.js request.json --rpc http://localhost:8545
node src/cli.js request.json --limit 100    # the same request, asking for less
```

Some wallets show only the hex data and the contract. That is enough:

```sh
echo 0x095ea7b3… | node src/cli.js --to 0xTOKEN --account 0xYOU
```

`--json` prints the full report. The exit code is 0 when the request was explained, 1 when it could not run, 2 for bad input, 3 when we do not understand the request or cannot run it and 4 when the contract would refuse it now.

**In your wallet or app.** Pass a node that supports `eth_simulateV1`, or any EIP-1193 provider connected to one:

```js
import { explain, http, withLimit } from './beforeyousign/src/index.js'

const report = await explain(request, { provider: http('https://eth.drpc.org'), account })
report.headline         // "0x66a9…a8af can take all your USDC, now and whenever more arrives."
report.grants[0].steps  // each attempt, with the amount measured from your balance
report.grants[0].off    // the requests that switch it off
report.grants[0].offByHand // the same calls, as you would type them on a block explorer
withLimit(request, 100_000_000n) // the same request, limited to 100 USDC
```

MetaMask and Rabby do not pass `eth_simulateV1` through to web pages, so a page cannot use `window.ethereum` here.

The package is not on npm yet.

## What it explains

| Request | What it runs |
| --- | --- |
| ERC-20 `approve`, `increaseAllowance`, also inside `multicall` or a wallet batch | Withdrawal now, a year later and after switching off |
| `permit` signature (EIP-2612 and DAI) | The same, plus switching off before the signature is used |
| Permit2 `PermitSingle` and `PermitBatch` | The same, plus one second after it ends |
| Approving Permit2 itself | A stranger is refused, then gets in with one more signature |
| Permit2 one-time transfer, EIP-3009 transfer | One withdrawal |
| Plain transfer | What moves |
| NFT `approve` and `setApprovalForAll` | The NFT leaves, comes back a year later and may leave again |

Anything else gets no explanation and exit code 3. If a request mixes a permission with a call we do not recognize, the headline says so. We never call a request safe.

## Three things most previews leave out

1. **An unlimited approval covers money you do not have yet.** The replay pays you again and shows it being taken.
2. **Setting a limit to zero does not cancel an unused signature.** An EIP-2612 permit resets the limit when someone submits it. Permit2’s `lockdown` has the same gap, so for Permit2 signatures we give you `invalidateNonces` too. The [tests](test/replay.mjs) do both on a chain with real signatures.
3. **A permission can be asleep.** A Permit2 signature does nothing until you approve Permit2 for that token. If you do that later, for any app, the old permission starts working. We run that too.

## How it works

1. Read the request. For a signature, read only the fields its type covers. Extra fields in the message are ignored because they are never signed.
2. Pin the latest block and run the request with `eth_simulateV1`. A signature does not exist yet, so we run the direct call that leaves the same permission.
3. Find each permission from the request and from `Approval` events. Then read the limit before and after from the contract.
4. Withdraw as the spender, by calling the token, or Permit2, directly. A one-time signature is run as the contract that would carry it out. This does not run the spender’s own code, so a spender cannot hide by acting differently in a simulation.
5. Measure every result from the account’s balance. A call that reports success and moves nothing is not counted.

## Limits

- The replay shows what an address *could* do. It does not judge whether you should trust it.
- The answer is only as honest as the node. A node you do not trust could report a refusal that is not real.
- On 28 December 2026 we explained two samples of 48 real approvals from recent Ethereum blocks without an error. That is not a guarantee. A call that needs more than 16 million gas, or half a block if that is less, is reported as failing.
- State can change after the pinned block. A token contract can also detect simulation or change its rules.
- Permissions are found from known calls and standard events. A token with its own scheme can hide one.
- We do not read the order attached to a Permit2 witness signature, or explain marketplace orders, account delegation (EIP-7702) or wallet permission requests (ERC-7715).
- We list up to 24 permissions and run up to four. Unlimited ones that work now come first. One NFT stands in for a whole collection.
- NFT collections that do not list their owners’ tokens are explained but not run.
- The node sees your request. Without `--rpc` or `ETH_RPC_URL` that is a public node: dRPC for Ethereum, or PublicNode for Arbitrum, Base, BNB Chain and Polygon. Other chains need your own node. Optimism’s public nodes refused the simulation when we tried.

## Develop

You need [Foundry’s](https://getfoundry.sh) `anvil` on your `PATH`. Tests start a private chain with the real Permit2 code and use no network.

```sh
npm test            # decoder, replay and command line
npm run build       # writes beforeyousign.html
node page/check.mjs # drives the page; needs playwright-core and CHROMIUM=<path>
node page/record.js # records new examples from mainnet
```

`test/lib/contracts.sol` holds the test tokens. To rebuild `contracts.json`, run `npm i --no-save solc@0.8.30`, then `node test/lib/compile.mjs`.

Research and design decisions are in [`DESIGN.md`](DESIGN.md).
