# Flusso

**Content you can audit.** Flusso writes a brand's or creator's campaign from its own sources and checks every claim. The publisher's own rule then decides what ships. That rule runs as a TapeOut latch circuit on X Layer, and every approved campaign gets a public receipt on X Layer DeWEB that anyone can check against the chain.

Give Flusso a website, a goal and the platforms you want. It plans the strategy and audiences and builds a content calendar. Then it writes platform-native posts for X, LinkedIn, Instagram, TikTok, newsletters and more, with visuals. Every claim carries a quote from a source, and its numbers must match that quote. You pay per campaign in USD₮0 before any work starts, and AI agents can order campaigns over MCP.

| | |
|---|---|
| App | https://flusso.kongclaves.xyz |
| Check a receipt | https://flusso.kongclaves.xyz/verify |
| MCP server for agents | `https://flusso.kongclaves.xyz/mcp` (workspace API key; payments by x402) |
| Submission | [SUBMISSION.md](SUBMISSION.md) for **OKX X Layer TapeOut Accelerate** |
| Demo | [docs/demo-script.md](docs/demo-script.md) |

## Contents

- [On X Layer mainnet](#on-x-layer-mainnet)
- [How it works](#how-it-works)
- [Using Flusso](#using-flusso)
- [Pricing](#pricing)
- [Running it yourself](#running-it-yourself)
- [Tests](#tests)
- [Project layout](#project-layout)
- [Dependencies](#dependencies)
- [The evidence agent](#the-evidence-agent)
- [Pre-existing vs new work](#pre-existing-vs-new-work)

## On X Layer mainnet

| What | Address or transaction |
|---|---|
| Flusso processor (#498, created with `createCPU` on the TapeOut factory) | `0xe4aF4902712bfDb157ed5ACFd70dA980d6e17B6d` |
| `SiteKeeperFactory` (deploys one keeper per publisher) | `0x512933cf73728f912b98df5087955374bc40a4ec` |
| First publisher's rule circuit: **#1 on processor #498** | [tape-out tx](https://www.oklink.com/xlayer/tx/0xe1e56f6899cca930d736da000e02b187dbd2d3bc382d2a7c0d5342c88b8c2738) |
| That publisher's `SiteKeeper` | `0xf532bd118017aac7d4c590c799c03dc28117488c` |
| First campaign check through the circuit | [`step()` tx](https://www.oklink.com/xlayer/tx/0xcf8106753448208e09a6b3be56529a0bae41d4053718f0871d6bbebb8b5bb12b) |

That first paid campaign ran out of model credit mid-repair and was refunded in full ([refund tx](https://www.oklink.com/xlayer/tx/0x5e8063db241e338983135913f15b43e4f86afc0ca699cb1051b8afe75e957add)), so no mainnet DeWEB receipt exists yet. The demo shows the full loop on a fork of X Layer mainnet, labelled as such: REPAIR, STRIP, PUBLISH, a DeWEB receipt and `/verify`.

## How it works

```mermaid
flowchart LR
  order[Website, goal, platforms<br/>from a person or an MCP agent] --> pay[Quote paid in USD₮0<br/>x402 via OKX's facilitator]
  pay --> write[Evidence agent + campaign pipeline<br/>every claim needs a source quote]
  write --> checks[Checks<br/>unsupported claims, conflicts, time-sensitive,<br/>primary source, stale sources, agent plan]
  checks --> step{"Publisher's circuit<br/>SiteKeeper calls step()"}
  step -- REPAIR --> repair[Rewrite failing claims] --> checks
  step -- STRIP --> strip[Remove failing claims] --> checks
  step -- PUBLISH --> receipt[Receipt on DeWEB<br/>SiteRegistry, SHA-256 per file]
  step -- HOLD --> refund[Automatic refund]
  receipt --> verify["/verify checks it against the chain"]
```

1. **A publisher sets its rule once.** A publisher is a brand or a creator in a workspace. Its rule says how many unsupported claims, source conflicts and time-sensitive claims it allows, and whether it requires a primary source, fresh sources and an agent plan. You can write the rule in plain English, pick the **strict** or **balanced** preset, or set the limits yourself. Flusso compiles it to NAND gates ([lib/circuit](lib/circuit)), checks it in a simulator, and tapes it out as the publisher's own circuit on the Flusso processor.
2. **A customer orders a campaign.** The order is a website, a goal, platforms and optional delivery notes. The customer pays the quote in USD₮0 before any work starts ([lib/payments](lib/payments)).
3. **Flusso writes it.** The evidence agent reads the brand's sources and past campaigns, and the six-stage pipeline writes the campaign. Then the checks run ([lib/loop](lib/loop)):
   - every claim must quote a source, and the numbers in a claim must appear in its quote;
   - a second model from another provider looks for claims the first one missed;
   - sources are archived, so the receipt still points at what the claim was checked against.
4. **The circuit decides, with no human in the loop.** The nine checks are the circuit's inputs: unsupported claims, source conflicts and time-sensitive claims take two bits each (0 to 3 or more), plus one bit each for a missing primary source, stale sources and a missing agent plan. Four latch bits count repair attempts, so the circuit is stateful. It answers PUBLISH, REPAIR (twice), STRIP, or HOLD for good on the third failure. Its outputs also say which group failed: claims, sources or the agent. Flusso calls `step()` once per check, through the publisher's `SiteKeeper` ([chain/contracts](chain/contracts)).
5. **PUBLISH writes the receipt.** The keeper refuses to publish anything the circuit didn't approve. On PUBLISH it opens the circuit's DeWEB container and writes the receipt through `SiteRegistry`, with a SHA-256 for every file. It binds `<circuit>.2.498.tape`, served at `https://<circuit>-2-498.tapekit.org`. A sealing event lists every file and hash, so [/verify](https://flusso.kongclaves.xyz/verify) can tell a real Flusso receipt from a forgery ([lib/receipt](lib/receipt), [lib/verify](lib/verify)).
6. **HOLD refunds the fee** from the operator wallet automatically.

A receipt proves the publisher's rule ran on these checks. It doesn't prove every claim is true, and the receipt says so.

## Using Flusso

**In the app** (https://flusso.kongclaves.xyz):

1. **Sign in with any EVM wallet.** Choose an Individual or a Team account. Teams invite members and create API keys in **Settings**.
2. **Add a publisher** in **Publishers**, as a brand or a creator. Set its rule in plain English or from a preset, and preview what the circuit would decide.
3. **Start a campaign.** Enter the website, the goal, the platforms and any delivery notes. You see the price, and on a publisher's first campaign the one-time setup fee too. Pay in USD₮0 on X Layer.
4. **Follow it in Campaigns.** Each check, each circuit decision and its transaction are listed. When it publishes, you get the deliverables and the receipt link. A held campaign shows its refund transaction.
5. **Check any receipt** at `/verify`. Nobody needs to sign in for this.

**Over MCP** (for AI agents): `POST https://flusso.kongclaves.xyz/mcp` with `Authorization: Bearer <workspace API key>`. The tools are `list_publishers`, `quote_campaign`, `create_campaign`, `get_campaign`, `get_deliverables`, `get_image` and `verify_receipt`. `quote_campaign` returns the price, split into the campaign part and any setup fee, together with the x402 payment requirements. The agent pays with x402 and then calls `create_campaign`. Nobody has to sign up.

## Pricing

Every campaign is paid before work starts, in USD₮0 through x402 ([config/pricing.ts](config/pricing.ts)):

- **5 USD₮0 per platform**, and **7** for Instagram and TikTok, which are image-led;
- a **one-time 10 USD₮0 setup fee** on a publisher's first campaign, which pays for its circuit and its receipt site on DeWEB.

Flusso holds no balances and sells no subscriptions. A campaign the circuit holds is refunded automatically.

## Running it yourself

Requirements: Node.js 24 or later, npm, and a Postgres database (Neon in production). Live campaigns also need an OpenRouter key and a Firecrawl key. Chain features need an X Layer RPC and an operator wallet.

```bash
npm ci
cp .env.example .env.local      # PowerShell: Copy-Item .env.example .env.local
npm run dev -- --port 3207      # the web app
npm run worker                  # the order worker: settles payments, runs the loop, refunds
npm run mcp                     # the MCP server (MCP_PORT)
```

[.env.example](.env.example) documents every variable. The groups:

| Group | Variables |
|---|---|
| App and database | `PUBLIC_BASE_URL`, `DATABASE_URL`, `TEST_DATABASE_URL`, `FLUSSO_STUDIO` |
| Models and sources | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `OPENROUTER_IMAGE_MODEL`, `SECOND_MODEL`, `FIRECRAWL_API_KEY`, optional `ARCHIVE_ACCESS_KEY` / `ARCHIVE_SECRET_KEY` |
| X Layer | `XLAYER_RPC_URL`, `OPERATOR_PRIVATE_KEY`, `FLUSSO_PROCESSOR`, `FLUSSO_PROCESSOR_NUMBER`, `KEEPER_FACTORY`, `OKB_DAILY_CAP` |
| Payments | `PAYMENTS_MODE` (`x402`, `transfer`, or `fake` for development only, refused in production), `OKX_API_KEY`, `OKX_SECRET_KEY`, `OKX_PASSPHRASE`, `USDT_FLOAT`, `COLD_ADDRESS` |
| Operations | `ALERT_WEBHOOK_URL`, `OKB_MIN_BALANCE`, `MCP_PORT` |
| Evidence agent | `ZETARIS_*`, `METERLESS_*`, `SAMPLE_MODE` (see [the evidence agent](#the-evidence-agent)) |

Keep the operator private key in `.env.local` for development, or in the server's env file in production. Never put it in the repository, on the command line or in logs.

**One-time chain setup.** This creates the Flusso processor on the TapeOut factory and deploys the `SiteKeeper` implementation and its factory. It skips whatever `FLUSSO_PROCESSOR` and `KEEPER_FACTORY` already name, and prints the env lines to add:

```bash
node --env-file-if-exists=.env.local --experimental-strip-types --no-warnings --import ./tests/resolve-ts.mjs scripts/chain-setup.ts
```

**Contracts.** The Solidity sources are in [chain/contracts](chain/contracts), with Hardhat tests in [chain/test](chain/test). Tests named `*.fork.test.js` run against a fork of X Layer mainnet:

```bash
cd chain && npm ci
npx hardhat test                  # local tests
FORK=1 npx hardhat test           # include the X Layer fork tests
npm run chain:abis                # from the repo root: compile and export the ABIs to lib/chain
```

**Production.** One Linux server runs the web app, the order worker, the MCP server and a daily operations job, behind Caddy with TLS. [deploy/README.md](deploy/README.md) covers packing a release, installing it, the checks to run before taking real payments, and updates.

## Tests

```bash
npm test            # 527 tests
npm run typecheck
npm run lint
```

The suite covers the rule compiler and simulator, check encoding, the repair loop, payments, refunds and pricing, receipts and the verifier, accounts and access, the MCP tools, and the evidence agent. Database tests run on PGlite, so they need no server. The contract tests live in [chain/test](chain/test) (see above).

## Project layout

| Path | What it holds |
|---|---|
| [app/](app) | Next.js pages and API routes: campaigns, publishers, settings, invites, `/verify` |
| [lib/circuit](lib/circuit) | Rule limits and presets, check encoding, the NAND compiler and netlist |
| [lib/rules](lib/rules) | Plain-English rules and decision previews |
| [lib/loop](lib/loop) | The checks, number checks, second model, source archiving, and the REPAIR / STRIP loop |
| [lib/chain](lib/chain) | X Layer clients, publisher onboarding, the keeper client, receipt publishing, the spend guard |
| [lib/payments](lib/payments) | Quotes, x402 and the facilitator, orders, refunds, pricing |
| [lib/jobs](lib/jobs) | The order queue and worker steps |
| [lib/receipt](lib/receipt), [lib/verify](lib/verify) | Receipt rendering and hashing, and receipt verification against the chain |
| [lib/accounts](lib/accounts), [lib/auth](lib/auth), [lib/publishers](lib/publishers) | Workspaces, wallet sign-in, publishers and access |
| [mcp/](mcp) | The MCP server and its tools |
| [chain/](chain) | `SiteKeeper` and `SiteKeeperFactory` contracts and their Hardhat tests |
| [lib/agent](lib/agent) | The evidence agent |
| [deploy/](deploy) | Production deployment |

## Dependencies

- **Runtime:** Next.js 15, React 19, `viem` (X Layer), `@modelcontextprotocol/sdk`, `openai` (the OpenRouter client), `zod`, `@neondatabase/serverless`, `@phosphor-icons/react`.
- **Chain:** the TapeOut factory, processor and `SiteRegistry` contracts on X Layer; USD₮0; OKX's x402 facilitator; Hardhat for the contracts.
- **Services:** Neon Postgres, OpenRouter (campaign models, the second model and images), Firecrawl, archive.org Save Page Now, and Zetaris for the evidence agent.
- **Development:** TypeScript, ESLint, and PGlite for database tests.

## The evidence agent

Before anything is written, the evidence agent turns the brand's data, verified facts and past campaigns into a few campaign decisions: claim policy, evidence reuse, channel priority, angle, audience or a risk flag. Code then checks each decision against the evidence it cites ([lib/agent](lib/agent)).

1. **Observe.** The brand's verified fact sheet goes into a world model, with each fact's source URL and section. A per-brand memory recalls which claims failed before, and why.
2. **Plan and act.** The model picks up to 6 evidence tools. Each tool is a fixed, parameterised query over Flusso's campaign store and live signals (Hacker News, Wikipedia pageviews), run through Zetaris. The model never writes SQL. Every returned row gets an evidence ID such as `claim_risk#2`.
3. **Decide and verify.** The model proposes decisions that cite evidence IDs. [verifyDecision](lib/agent/reasoning-agent.ts) rejects any decision that cites an ID the agent never received, lacks the right kind of evidence, or states a number that appears nowhere in its evidence or the brief. Rejected decisions go back once with the reasons.
4. **Apply and learn.** Accepted decisions go into the context every campaign stage reads, and are saved on the campaign as `agentPlan`. A missing plan is one of the circuit's inputs. After the campaign, the memory stores its failed claims and outcome for next time.

The loop is bounded: 6 tool calls, 1 revision round and 2 to 3 model calls per run.

These commands replay recorded runs, with no credentials and no network:

```bash
npm run agent:sample -- samples/allbirds-newsletter
npm run agent:sample -- samples/linear-asks
npm run agent:sample -- samples/wise-freelancers
```

`npm run agent -- samples/<name>` runs one live; that needs Zetaris (`ZETARIS_*`) and a model key. Each run writes JSONL traces to `logs/`. The Zetaris setup is described in [docs/zetaris/README.md](docs/zetaris/README.md).

## Pre-existing vs new work

The TapeOut event opened on 16 October 2026. Everything that existed before 25 November 2026 is pre-existing.

| | What | When |
|---|---|---|
| **Pre-existing (declared)** | Flusso's content engine: Firecrawl discovery, campaign strategy, the content calendar, the six-stage campaign pipeline, claim governance and the proof report, the Neon store, exports and the Next.js studio. Also the evidence agent, with its Zetaris integration and the vendored world-model and memory engines. | Before 25 Nov |
| **Third-party (declared)** | The TapeOut factory, processor and `SiteRegistry` contracts on X Layer; OKX's x402 facilitator; USD₮0; the Meterless world-model and H-MEM reference engines ([vendor/meterless](vendor/meterless), Apache-2.0) | Upstream |
| **New for TapeOut** | Individual and Team accounts with wallet sign-in; brand and creator publishers; plain-English rules and presets; check-input encoding; the NAND compiler and simulator with latches; the Flusso processor and per-publisher circuits; the `SiteKeeper` and `SiteKeeperFactory` contracts (`chain/`); the autonomous REPAIR / STRIP / HOLD loop; numbers-against-quotes, second-model and missed-claim checks; source archiving; DeWEB receipts, `/verify` and the verifier; x402 payments with refunds; per-platform prices, the one-time publisher setup fee and delivery notes; the MCP server; Studio owners; the AWS production deployment with a self-hosted Zetaris; and the tests for all of it | 25 Nov to 7 Dec |

[SUBMISSION.md](SUBMISSION.md#work-done-during-the-event) has the full list.
