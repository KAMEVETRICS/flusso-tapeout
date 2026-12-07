# Flusso — TapeOut Accelerate submission

**Content you can audit.** Flusso writes a brand's or creator's campaign from its own sources, checks every claim, and lets the publisher's own rule decide what ships. The rule runs as a TapeOut latch circuit on X Layer, and every approved campaign gets a public receipt on X Layer DeWEB that anyone can check against the chain.

## Access

| | |
|---|---|
| App | https://flusso.kongclaves.xyz |
| Check a receipt | https://flusso.kongclaves.xyz/verify |
| MCP server for agents | https://flusso.kongclaves.xyz/mcp (workspace API key; payments by x402) |
| Code | https://github.com/KAMEVETRICS/flusso-open-agent-2026 |
| Demo video | _TODO: link_ |

Sign in with any EVM wallet. A campaign is paid for in USD₮0 on X Layer before any work starts.

## TapeOut features used

| Feature | How Flusso uses it |
|---|---|
| **Processor** | The Flusso processor, created with `createCPU` on the TapeOut factory: `0xe4aF4902712bfDb157ed5ACFd70dA980d6e17B6d` (processor #498, X Layer mainnet). |
| **Circuits** | Each publisher's content rule is compiled to NAND and taped out as its own 9-input / 7-output circuit on the Flusso processor. First mainnet circuit: **#1 on processor #498**, taped out on 7 December 2026 ([tape-out tx](https://www.oklink.com/xlayer/tx/0xe1e56f6899cca930d736da000e02b187dbd2d3bc382d2a7c0d5342c88b8c2738)) and held by its publisher's SiteKeeper `0xf532bd118017aac7d4c590c799c03dc28117488c`. Its first campaign check is [this `step()` transaction](https://www.oklink.com/xlayer/tx/0xcf8106753448208e09a6b3be56529a0bae41d4053718f0871d6bbebb8b5bb12b). |
| **Latches and `step()`** | The circuit is stateful: 4 latch bits count repair attempts, so it answers PUBLISH, REPAIR (twice), STRIP, or HOLD for good on the third failure. Flusso calls `step()` once per check. |
| **SiteKeeper** | Our own contracts (`chain/contracts`): `SiteKeeperFactory` at `0x512933cf73728f912b98df5087955374bc40a4ec` deploys one keeper per publisher. The keeper owns the publisher's circuit, runs every check through it, records each decision on-chain, and refuses to publish anything the circuit did not approve. |
| **DeWEB receipts** | On PUBLISH, the keeper opens the circuit's container and writes the receipt through `SiteRegistry`, with a SHA-256 for every file, and binds `<circuit>.2.498.tape`, served at `https://<circuit>-2-498.tapekit.org`. A sealing event lists every file and hash, so `/verify` can tell a Flusso receipt from a forgery. |
| **X Layer payments** | Per-campaign fees in USD₮0 through x402 and OKX's facilitator; automatic refunds on HOLD. |

**Status at submission:** the processor, the keeper factory and the first publisher's circuit and keeper are live on X Layer mainnet, and a real paid campaign ran its first check through that circuit. That campaign ran out of model credit mid-repair and was refunded in full ([refund tx](https://www.oklink.com/xlayer/tx/0x5e8063db241e338983135913f15b43e4f86afc0ca699cb1051b8afe75e957add)), so no mainnet DeWEB receipt exists yet. The full loop (REPAIR, STRIP, PUBLISH, a DeWEB receipt and `/verify`) is shown in the demo on a fork of X Layer mainnet, labelled as such.

The nine circuit inputs are the measured checks: unsupported claims, source conflicts and time-sensitive claims (two bits each, counting 0 to 3 or more), plus one bit each for a missing primary source, stale sources and a missing agent plan. The seven outputs are the decision (PUBLISH, REPAIR, STRIP or HOLD) and which group failed: claims, sources or the agent. A receipt proves the publisher's rule ran on these checks. It does not prove every claim is true, and the receipt says so.

## How it works

1. A publisher (a brand or a creator) sets its rule once in plain English or from a preset. Flusso compiles it to a circuit.
2. A customer, a person or an AI agent, gives a website, a goal, platforms and optional delivery notes, and pays the quote in USD₮0.
3. Flusso's evidence agent reads the brand's sources and past campaigns through Zetaris, then writes the campaign. Every claim needs a quote from a source, its numbers must match the quote, and a second model from another provider looks for claims the first one missed.
4. The circuit decides. REPAIR rewrites failing claims, STRIP removes them, and the campaign is checked again, with no human in the loop.
5. PUBLISH writes the receipt to DeWEB. HOLD refunds the fee.

## Target users

- **Brands and Web3 marketing teams** who need content they can stand behind, with a public record of what was checked.
- **Creators, KOLs and InfoFi accounts** whose reach depends on being trusted, and who want proof they don't post unsupported claims.
- **AI agents** that order content for their operators through MCP and pay with x402, with no human sign-up.

## How we reach them

- **X Layer and OKX ecosystem projects first:** every receipt links back to Flusso, so each published campaign advertises the product to the next team.
- **Creators and InfoFi platforms:** a receipt link next to a post is a credibility signal that costs the creator 5 USD₮0.
- **Agent marketplaces and MCP directories:** the MCP server lets other agents buy verified content directly.

## Revenue model

Pay per campaign, before work starts, in USD₮0 through x402: **5 USD₮0 per platform, 7 for Instagram and TikTok** (image-led), plus a **one-time 10 USD₮0 setup fee** on a publisher's first campaign, which pays for its receipt site on DeWEB and its circuit. After that, the on-chain cost of a campaign is a fraction of a cent in gas. There are no balances and no subscriptions, so Flusso never holds customer money. A campaign the circuit holds is refunded automatically.

## Why customers stay

- Each publisher's receipt site builds a **public track record**: every campaign, every check and every decision, on-chain and in one place.
- **Rules and memory persist per workspace:** the publisher's circuit, its brand model, and the agent's memory of past claims and performance carry into every new campaign, so later campaigns are faster and better grounded.
- Agents that integrate over MCP keep ordering without anyone signing in.

## Work done during the event

The TapeOut event opened on 16 October 2026. Flusso's content engine predates it (see [README](README.md#pre-existing-vs-new-work)). The Zetaris evidence agent was built from 25 to 27 October for another hackathon and is declared as such. **Everything below was built for TapeOut, from 25 November to 7 December 2026**, and is uncommitted until the final submission commit (about 31,000 added lines, lockfiles included, in 212 new and 54 changed files):

- Individual and Team accounts with wallet sign-in, and brand and creator publishers;
- the rule system: plain-English rules and presets, check-input encoding, and a NAND compiler and simulator with latch support;
- the Flusso processor and per-publisher latch circuits on X Layer mainnet;
- the `SiteKeeper` and `SiteKeeperFactory` contracts, with Hardhat tests against forked X Layer;
- the autonomous loop: checks, REPAIR, STRIP and HOLD, with the circuit deciding each step;
- new correctness checks: numbers against quotes, a second model, missed claims, and source archiving;
- DeWEB receipts and the `/verify` page and verifier;
- per-campaign x402 payments in USD₮0, settled on-chain before work starts, with automatic refunds, per-platform prices and a one-time publisher setup fee;
- the MCP server for agents;
- production hosting on AWS with a self-hosted Zetaris;
- 527 automated tests, plus mutation checks on every security and payment fix.
