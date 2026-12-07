# Flusso demo script (under 3 minutes)

Recorded on the live app, https://flusso.kongclaves.xyz, on X Layer mainnet. Times are targets; the voice-over is a guide, not a script to read word for word.

Before recording:

- a wallet with enough USD₮0 for one campaign (5 per platform, 7 for Instagram or TikTok, plus 10 once for a new publisher);
- a publisher with its rule set and one paid campaign behind it (its circuit is taped out with its first paid campaign);
- one campaign already finished and published, so the receipt and `/verify` steps don't wait on the agent;
- an MCP client (Claude Code or Claude Desktop) connected to `https://flusso.kongclaves.xyz/mcp` with a workspace API key.

## 0:00 – 0:15 · The problem

**Screen:** the home page.

> AI writes a lot of marketing now, and nobody can check it. Flusso writes a brand's campaign from its own sources, checks every claim, and lets the publisher's own rule decide what ships. That rule runs on X Layer, and every approved campaign gets a public receipt.

## 0:15 – 0:40 · The rule becomes a circuit

**Screen:** `/publishers`. Open the publisher and show its rule in plain English, then its status line, "On X Layer · rule circuit #…".

> The publisher writes its rule once, in plain English or from a preset. Flusso compiles it to NAND gates and tapes it out as its own circuit on the Flusso TapeOut processor. It has latches: they count repair attempts, so the rule can say "repair twice, then hold".

## 0:40 – 1:10 · Order and pay

**Screen:** the new-campaign form. Enter a website and a goal, pick X and TikTok, show the per-platform prices and the total, type a delivery note ("3 threads and 5 TikTok slides"). Pay; the wallet asks to sign the USD₮0 transfer. Show the confirmation with the transaction hash.

> Pricing is per campaign, plus a one-time setup fee for a new publisher's receipt site, paid in USD₮0 through x402 before any work starts. Flusso never holds a balance, and if the circuit holds the campaign, the fee is refunded automatically.

## 1:10 – 1:50 · The checks and the circuit's decisions

**Screen:** the finished campaign's page, the check timeline. Point at one REPAIR, one STRIP and the final PUBLISH, each with its `step()` transaction.

> Every claim must quote a source, its numbers must match the quote, and a second model from another provider looks for claims the first one missed. The measured checks go into the circuit as nine bits. Here it said REPAIR: the failing claims were rewritten. Then STRIP: one claim still had no source, so it was removed. Then PUBLISH. No human in the loop. Each decision is a transaction on X Layer.

## 1:50 – 2:20 · The receipt and `/verify`

**Screen:** click the receipt link to `https://<circuit>-2-498.tapekit.org`. Show the campaign files and their hashes. Then open `/verify`, paste the receipt address, and show every check passing.

> The receipt lives on X Layer DeWEB, written by the publisher's own SiteKeeper contract, which refuses to publish anything the circuit didn't approve. Anyone can check it at /verify: the hashes, the circuit's decision and the sealing event all come from the chain. A receipt proves the rule ran on these checks; it doesn't claim every sentence is true, and it says so.

## 2:20 – 2:50 · An agent orders content

**Screen:** the MCP client. Ask it to list publishers and quote a campaign; show `list_publishers` and `quote_campaign` running. Then ask it to verify the receipt from the previous step with `verify_receipt`.

> Agents use Flusso too. Over MCP, an agent can list publishers, get a quote, order a campaign paid by x402, collect the deliverables and verify the receipt, with no one signing in.

## 2:50 – 3:00 · Close

**Screen:** the receipt site.

> Flusso: content you can audit, on X Layer.

## If the mainnet campaign isn't ready

No mainnet campaign has published yet: the first one (circuit #1 on processor #498) ran its first check on mainnet, then was refunded when the model credit ran out. So for the video:

- the 0:15 section shows the real mainnet publisher and "rule circuit #1";
- the 1:10 and 1:50 sections use a rehearsal campaign on a fork of X Layer mainnet, labelled on screen as "rehearsal on a fork of X Layer mainnet";
- never present fork transactions as mainnet ones.
