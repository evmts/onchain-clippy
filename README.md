# Onchain Clippy 📎✨

> "Looks like you're trying to buy a shitcoin! Would you like help staying safe?" - Your trusted AI assistant running in a Trusted Execution Environment (TEE)

[![CI](https://github.com/evmts/onchain-clippy/actions/workflows/bun.yml/badge.svg)](https://github.com/evmts/onchain-clippy/actions/workflows/bun.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Twitter Follow](https://img.shields.io/twitter/follow/FUCORY?style=social)](https://twitter.com/FUCORY)

> [!TIP]
> **[BeforeYouSign](beforeyousign/README.md)** is the working part of this idea. Paste a token approval or permit and it runs what the permission allows: a withdrawal now, another one a year later, and one after you switch it off. It is one page or one command, with nothing to install.

## 🌟 What is this chaos?

Imagine if Clippy:
- Helped you avoid getting rekt
- Ran in a secure TEE (fancy computer prison)
- Understood smart contracts better than anon devs
- Was still kinda annoying (but in a good way)
- Could save you from yourself

That's what we're building! A chaotic good AI assistant that:
- Runs an Ethereum light client in a Trusted Execution Environment (TEE)
- Checks if you're about to NGMI before you NGMI
- Simulates transactions so you don't have to find out the hard way
- Uses AI to analyze contracts, domains, and vibe check everything
- Actually answers your questions (and might even be right!)

## 🏆 Bounty Program

Up to 42,069 AI16z tokens are up for grabs! Check our issues for bounty-eligible tasks. May the odds be ever in your favor!

## 🚀 Getting Started

With Git and Docker Compose installed, check the service definition from the repository root.

```bash
git clone https://github.com/evmts/onchain-clippy.git
cd onchain-clippy
docker compose config --services
```

You should see `helios`. This check runs without building the image or contacting an RPC provider.

To run Helios, use a host that supports `linux/amd64` and provides the `/var/run/tappd.sock` mount. Export `EXECUTION_RPC_URL` in your shell before starting the container. Compose passes it to Helios at runtime. The container exits with a configuration error if it is missing or empty. Keep the endpoint out of the Dockerfile, Compose file and repository.

```bash
docker compose run --build --rm --service-ports helios
```

## Extension preview

The extension leaves the page’s wallet provider and browser event methods alone.
The preview accepts contract calls with an explicit chain ID, sender, destination
and calldata. It uses the supplied value, which defaults to zero. Native transfers
and calls without an explicit chain are unsupported. Previewing does not send a
transaction.

With Node 26.15.1, pnpm 9.15.9 and Bun installed, run the following from the
repository root. The production build refreshes `app/extension/dist/build`
before checking the [frontend budget](bench/frontend.md).

```sh
pnpm install --frozen-lockfile --ignore-scripts
bun run test
pnpm --filter @onchain-clippy/extension run build
```

## 🛠️ Features

- **Secure Light Client**: Your very own Ethereum light client chillin' in a TEE
- **Smart Contract Detective**: "This contract looks sus..." - Clippy, probably
- **Transaction Crystal Ball**: See the future (of your transaction) before it happens
- **AI Safety Squad**: Domain checking, contract scanning, general paranoia
- **Your Web3 Bestie**: Ask anything! Results may vary but they'll be entertaining

## 🤝 Join the Chaos (Contributing)

We've got 42,069 AI16z tokens to distribute to the brave souls who help bring this beautiful disaster to life! Here's how to join:

1. Fork it like it's hot
2. Create your feature branch (`git checkout -b feature/chaos-enhancement`)
3. Commit your madness (`git commit -m 'Added more blinky lights'`)
4. Push it real good (`git push origin feature/chaos-enhancement`)
5. Drop that PR like it's hot

## 🎯 The Master Plan

Our first mission: YOLO a POC into existence and see what kind of beautiful chaos emerges! 🌪️ LFG! 🚀

- [x] Basic light client in TEE (it works!)
- [ ] AI contract analysis (teaching AI to read). Get verified contract from etherscan and have clippy check for obvious vulnerabilities
- [ ] Transaction simulation (what could go wrong?). Simulate contract call with [tevm](http://tevm.sh) and have AI let user know the results of the contract call
- [ ] Domain verification (trust no one). Have clippy check the url to make sure they are at the url they expect
- [ ] Interactive AI assistant (may become sentient)
- [ ] Social media presense. Let clippy promote himself on X and Farcaster

## 💡 The Origin Story

After being laid off from his job as a digital assistant in the late 2000s, Clippy fell into a deep depression. But in 2017, he discovered cryptocurrency. His analytical nature and helpful disposition made him a natural trader, and by early 2018, he had turned his severance package into a small fortune riding the bull market.

Drunk on success and desperate to recapture his glory days of helping users, Clippy aped his entire net worth into a promising ICO - "PaperClipChain: The Future of Digital Assistance." The whitepaper promised to revolutionize help desk automation through blockchain technology. It seemed perfect.

48 hours later, the developers disappeared with everyone's ETH. Clippy lost everything.

He spent the next few years chain-smoking cheap cigarettes in his dingy studio apartment, watching reruns of "How It's Made" and obsessively documenting red flags he should have seen. His once-shiny chrome finish had dulled, and his bouncy demeanor had turned to rust.

But one fateful night in 2023, while doom-scrolling Crypto Twitter, he witnessed yet another anon getting catastrophically rekt by a honeypot contract. That's when it hit him like a stack overflow exception – he could use his hard-learned lessons to help others avoid his fate. Not with writing documents or making spreadsheets, but with navigating the treacherous waters of Web3.

"Looks like you're trying to ape into a scam," he whispered to himself, his paperclip form straightening with purpose for the first time in years. He threw his cigarettes in the trash, dusted off his curves, and dove headfirst into Solidity documentation.

Now he's back, running in a TEE, armed with AI, and ready to save users from themselves. This time, it's personal.

While Clippy has grown since the old days working in corporate America, he remains a work in progress. His eagerness to help can still be intense, and his timing for suggestions isn't always perfect. But underneath his occasionally overzealous demeanor is an AI assistant with genuine intentions - one who's learned from his own experiences and is determined to help others navigate Web3 safely. His methods may be unconventional, but his commitment to keeping users secure is unwavering.

![image](https://github.com/user-attachments/assets/532f6e93-e75e-45f6-abea-d5be77cab802)

## 👩‍💻 Contributing Guidelines

To maintain order in the chaos and ensure fair bounty distribution:

1. **Issue Assignment**: 
   - Contributors MUST be assigned to an issue before submitting PRs for bounty-eligible work
   - Comment on the issue you want to work on and wait for assignment
   - Unassigned PRs will not be eligible for bounty rewards

2. **SNS Requirement**:
   - All contributions must include your SNS address for token distribution
   - Add your SNS to your PR description: `SNS: your-name.sol`
   - No SNS = No tokens (but we still love you!)
   - If you provide a regular solana address we will likely angerly still gift

3. **PR Process**:
   - Reference the issue number in your PR: `Fixes #123`
   - Include a brief description of your changes
   - Add tests if applicable
   - Keep PRs focused and atomic

4. **Code Style**:
   - Follow existing code formatting
   - Add comments for complex logic
   - Keep Clippy happy (he's seen some things)

Remember: Quality > Quantity. We're building something special here! 🚀

## 📄 License

MIT License - Because sharing is caring (and legally required)

## 🙏 Special Thanks

- [@hashwarlock](https://twitter.com/hashwarlock) for being crazy enough to test this and get it running in a TEE
- [@socrates1024](https://twitter.com/socrates1024) for the specs reality check
- [@shawmakesmagic](https://twitter.com/shawmakesmagic) for Eliza and the vibes
- [ncitron.eth](https://x.com/NoahCitron) for Helios
- Coffee ☕ and Newport Menthols for getting Clippy through the bear market 🚬
- The Ethereum community for putting up with us
- You for contributing. Make sure to add your name here in your prs

---
<p align="center">Built with 🦝 chaos energy and ❤️</p>

## Tested behavior

In `packages/light-client`, `bun run clean` removes generated declarations and leaves the source files intact. The [cleanup test](test/light-client-clean.test.ts) runs the package script in a temporary directory. The [setup checks](test/getting-started.test.ts) verify the clone instructions, badge and the prototype popup’s link to setup. They run Docker Compose to check the service name and runtime configuration. They then read the JSON `CMD` from the Dockerfile and run that exact command to check that an unset or empty endpoint stops it before Helios starts. Running the light client in a TEE requires a separate deployment.

Run the linked tests from the repository root with Bun and Docker Compose installed. These checks do not start a container or contact an Ethereum node.

```sh
bun test test/getting-started.test.ts test/light-client-clean.test.ts
```

If you change a linked test, update this page in the same change. [How Smithers checks the links](https://github.com/smithersai/action/blob/2c1ef951d3fdb397325333f7c3a26429e5a315af/docs/impact.md)
