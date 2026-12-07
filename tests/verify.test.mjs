/* global Response, structuredClone */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
import { encodeInputs, N_IN, N_OUT, N_STATE } from "../lib/circuit/encoding.ts";
import { fromHex, packBits, stepNetlist, toHex, unpackBits } from "../lib/circuit/netlist.ts";
import { buildRuleNetlist, PRESETS } from "../lib/circuit/rule.ts";
import { createSimulatorKeeper } from "../lib/loop/simulator-keeper.ts";
import { summarizeProof } from "../lib/proof.ts";
import { buildReceiptModel } from "../lib/receipt/model.ts";
import { renderReceiptHtml } from "../lib/receipt/render.ts";
import { verifyReceipt } from "../lib/verify/verify-receipt.ts";

const { pack: SAMPLE } = JSON.parse(readFileSync(new URL("../output_examples/campaigns/allbirds-nightshift.json", import.meta.url), "utf8"));
const CAMPAIGN = "0f6b1c2d-3e4f-4071-8293-a4b5c6d7e8f9";
const HEX32 = "0f6b1c2d3e4f40718293a4b5c6d7e8f9";
const RECEIPT_URL = "https://pub-2-1.tapekit.org/c/" + HEX32 + "/index.html";
const PROCESSOR = "0x2222222222222222222222222222222222222222";
const KEEPER = "0x3333333333333333333333333333333333333333";
const OPERATOR = "0x4444444444444444444444444444444444444444";
const CLEAN = { unsupported: 0, conflicts: 0, timeSensitive: 0, missingPrimary: false, stale: false, agentMissing: false };
const sha256 = (text) => "0x" + createHash("sha256").update(text, "utf8").digest("hex");

// A published receipt for the sample campaign: one claim left, checked REPAIR then PUBLISH under the strict rule.
async function receipt({ limits = PRESETS.strict, decisionOverride = null } = {}) {
  const pack = structuredClone(SAMPLE);
  const claims = pack.proofReport.claims;
  pack.proofReport = summarizeProof(claims.map((claim, index) => (index === 0 ? claim : { ...claim, resolutionStatus: "repaired", repairAction: "removed" })));
  const keeper = createSimulatorKeeper(PRESETS.strict);
  const checks = [];
  for (const m of [{ ...CLEAN, unsupported: 2 }, CLEAN]) {
    const chain = await keeper.check(CAMPAIGN, encodeInputs(m));
    checks.push({ attempt: chain.attempt, measurements: m, inputBits: chain.inputBits, output: chain.output, txHash: chain.txHash, action: null });
  }
  const model = buildReceiptModel({
    campaignId: CAMPAIGN, pack, publisher: { name: "Allbirds", website: "https://www.allbirds.com", xHandle: null, kind: "brand", wallet: "0x1111111111111111111111111111111111111111" },
    subject: "Allbirds", checks, limits: PRESETS.strict,
    chain: { processor: PROCESSOR, keeper: KEEPER, ruleCircuitId: "42", checkInputVersion: 1, rpcUrl: "https://rpc.xlayer.tech" },
    createdAt: "2026-11-27T09:00:00.000Z", publishedAt: "2026-11-27T11:00:00.000Z"
  });
  model.limits = limits;
  if (decisionOverride) model.checks[0].decision = decisionOverride;
  return { model, checks, html: renderReceiptHtml(model) };
}

// The chain as the receipt's keeper and processor recorded it, under the strict rule.
const SEAL_TX = "0x" + "5e".repeat(32);
// seal: the keeper's Receipt event for the campaign (files, their SHA-256, who sent it); by default
// Flusso's operator sealed exactly this page. null: no seal was found.
function fakeChain({ fileHtml, checks, info = { processor: PROCESSOR, operator: OPERATOR }, sender = OPERATOR, rule = 42n, seal = undefined }) {
  const { netlist } = buildRuleNetlist(PRESETS.strict);
  const events = [];
  let state = new Array(N_STATE).fill(0);
  for (const check of checks) {
    const step = stepNetlist(netlist, N_IN, N_OUT, check.inputBits, state);
    state = step.nextStateBits;
    events.push({ attempt: check.attempt, rule, data: toHex(packBits(check.inputBits)), output: toHex(packBits(step.outputBits)), txHash: check.txHash, sender });
  }
  const calls = [];
  return {
    calls,
    async fileSha256(path, keeper) { calls.push(["fileSha256", path, keeper]); return sha256(fileHtml); },
    async step(processor, rule, input, stateHex) {
      calls.push(["step", processor, rule]);
      const result = stepNetlist(netlist, N_IN, N_OUT, unpackBits(fromHex(input), N_IN), unpackBits(fromHex(stateHex), N_STATE));
      return { output: toHex(packBits(result.outputBits)), state: toHex(packBits(result.nextStateBits)) };
    },
    async netlist() { return toHex(netlist); },
    async checkedEvents(keeper, campaignId, txHashes) { calls.push(["checkedEvents", keeper, campaignId, txHashes.length]); return events; },
    async keeperInfo() { return info; },
    async receiptSeal(keeper, campaignId, hints) {
      calls.push(["receiptSeal", keeper, campaignId, hints]);
      return seal === undefined ? { files: ["index.html"], sha256s: [sha256(fileHtml)], sender: OPERATOR, txHash: SEAL_TX } : seal;
    }
  };
}

function fakeFetch(pages) {
  const fetched = [];
  const fn = async (url) => {
    fetched.push(String(url));
    const page = pages[String(url)];
    return page === undefined ? new Response("not found", { status: 404 }) : new Response(page, { status: 200, headers: { "content-type": "text/html" } });
  };
  fn.fetched = fetched;
  return fn;
}
const deps = (fetch, chain, extra = {}) => ({ fetch, chain, recheckSources: false, flusso: { processor: PROCESSOR, operator: OPERATOR }, ...extra });

test("the replay matches the recorded decisions", async () => {
  const { html, checks } = await receipt();
  const chain = fakeChain({ fileHtml: html, checks });
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), chain));
  assert.deepEqual(
    [report.fileIntact, report.issuedByFlusso, report.checksReplayed, report.ruleMatchesLimits, report.finalInputsMatchClaims],
    [true, true, true, true, true],
    report.problems.join("\n")
  );
  assert.deepEqual(report.problems, []);
  assert.equal(report.campaignId, CAMPAIGN);
  assert.deepEqual(chain.calls.find((call) => call[0] === "fileSha256"), ["fileSha256", "c/" + HEX32 + "/index.html", KEEPER]);
  assert.ok(chain.calls.some((call) => call[0] === "step" && call[1] === PROCESSOR && call[2] === 42n));
});

test("a receipt stating a decision the circuit did not make fails the replay", async () => {
  const { html, checks } = await receipt({ decisionOverride: "PUBLISH" });
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), fakeChain({ fileHtml: html, checks })));
  assert.equal(report.checksReplayed, false);
  assert.ok(report.problems.some((problem) => /Check 1/.test(problem)));
});

test("a tampered receipt fails fileIntact", async () => {
  const { html, checks } = await receipt();
  const tampered = html.replace("Allbirds", "Allbirdz");
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: tampered }), fakeChain({ fileHtml: html, checks })));
  assert.equal(report.fileIntact, false);
  assert.ok(report.problems.some((problem) => /changed after publishing/.test(problem)));
});

test("edited limits fail ruleMatchesLimits", async () => {
  const { html, checks } = await receipt({ limits: PRESETS.balanced });
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), fakeChain({ fileHtml: html, checks })));
  assert.equal(report.fileIntact, true, "the file itself is the one on chain");
  assert.equal(report.ruleMatchesLimits, false);
  assert.ok(report.problems.some((problem) => /stated limits/.test(problem)));
});

// Anyone can deploy a keeper that names Flusso's processor and operator, then check and publish as its
// authority. Only Flusso can send from Flusso's operator, so that is what "issued by Flusso" rests on.
test("a receipt whose checks Flusso's operator did not send is not a Flusso receipt", async () => {
  const { html, checks } = await receipt();
  const chain = fakeChain({ fileHtml: html, checks, sender: "0x5555555555555555555555555555555555555555" });
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), chain));
  assert.equal(report.issuedByFlusso, false);
  assert.ok(report.problems.some((problem) => /not sent by Flusso/.test(problem)));
});

test("a publisher that later changed its keeper's operator keeps its receipts", async () => {
  const { html, checks } = await receipt();
  const chain = fakeChain({ fileHtml: html, checks, info: { processor: PROCESSOR, operator: "0x5555555555555555555555555555555555555555" } });
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), chain));
  assert.equal(report.issuedByFlusso, true, report.problems.join("\n"));
});

test("a keeper on another processor is not a Flusso receipt", async () => {
  const { html, checks } = await receipt();
  const chain = fakeChain({ fileHtml: html, checks, info: { processor: "0x6666666666666666666666666666666666666666", operator: OPERATOR } });
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), chain));
  assert.equal(report.issuedByFlusso, false);
});

test("a source whose quote disappeared is reported", async () => {
  const { html, checks, model } = await receipt();
  const claim = model.claims[0];
  const fetch = fakeFetch({ [RECEIPT_URL]: html, [claim.sourceUrl]: "<html><body><p>Our shoes are now made of moonlight.</p></body></html>" });
  const report = await verifyReceipt(RECEIPT_URL, deps(fetch, fakeChain({ fileHtml: html, checks }), { recheckSources: true }));
  assert.equal(report.sources.length, 1);
  assert.deepEqual([report.sources[0].url, report.sources[0].quoteFound, report.sources[0].secondModelAgrees], [claim.sourceUrl, false, null]);
  assert.ok(report.problems.some((problem) => problem.includes(claim.sourceUrl)));

  const kept = fakeFetch({ [RECEIPT_URL]: html, [claim.sourceUrl]: "<html><body><script>var x = 1;</script><p>" + claim.quote.replace(/&/g, "&amp;") + "</p></body></html>" });
  const fine = await verifyReceipt(RECEIPT_URL, deps(kept, fakeChain({ fileHtml: html, checks }), { recheckSources: true }));
  assert.equal(fine.sources[0].quoteFound, true, fine.problems.join("\n"));
  assert.equal(fine.sources[0].numbersMatch, true);
});

test("the second model rechecks a claim only when a model is given", async () => {
  const { html, checks, model } = await receipt();
  const claim = model.claims[0];
  const pages = { [RECEIPT_URL]: html, [claim.sourceUrl]: "<p>" + claim.quote + "</p>" };
  const generate = async (request) => ({ output: { opinions: request.input.claims.map((c) => ({ claimId: c.claimId, agrees: false, reason: "The page no longer says this." })) }, model: "anthropic/claude-sonnet-5.5" });
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch(pages), fakeChain({ fileHtml: html, checks }), { recheckSources: true, generate }));
  assert.equal(report.sources[0].secondModelAgrees, false);
});

test("only TapeKit receipt addresses are verified, and private source addresses are never fetched", async () => {
  const { html, checks, model } = await receipt();
  await assert.rejects(verifyReceipt("https://evil.example/c/" + HEX32 + "/index.html", deps(fakeFetch({}), fakeChain({ fileHtml: html, checks }))), /TapeKit/);
  await assert.rejects(verifyReceipt("http://pub-2-1.tapekit.org/c/" + HEX32 + "/index.html", deps(fakeFetch({}), fakeChain({ fileHtml: html, checks }))), /TapeKit/);
  model.claims[0].sourceUrl = "http://169.254.169.254/latest/meta-data/";
  const sneaky = renderReceiptHtml(model);
  const fetch = fakeFetch({ [RECEIPT_URL]: sneaky });
  const report = await verifyReceipt(RECEIPT_URL, deps(fetch, fakeChain({ fileHtml: sneaky, checks }), { recheckSources: true }));
  assert.deepEqual(fetch.fetched, [RECEIPT_URL]);
  assert.match(report.sources[0].skipped, /not a public web address/);
});

// Sources are fetched by Flusso's server. A public page that redirects to a private address (cloud
// metadata, localhost) must not be followed there; a public redirect still is.
test("a source redirect is followed only to public addresses", async () => {
  const { html, checks, model } = await receipt();
  const claim = model.claims[0];
  const moved = "https://www.allbirds.com/moved-page";
  const pages = (target) => async (url, init = {}) => {
    const address = String(url);
    if (address === RECEIPT_URL) return new Response(html, { status: 200 });
    assert.equal(init.redirect, "manual", "redirects are followed by hand, hop by hop");
    if (address === claim.sourceUrl) return new Response("", { status: 302, headers: { location: target } });
    if (address === moved) return new Response("<p>" + claim.quote + "</p>", { status: 200 });
    throw new Error("fetched " + address);
  };
  const toMetadata = await verifyReceipt(RECEIPT_URL, deps(pages("http://169.254.169.254/latest/meta-data/"), fakeChain({ fileHtml: html, checks }), { recheckSources: true }));
  assert.match(toMetadata.sources[0].skipped, /not a public web address/);
  const toPublic = await verifyReceipt(RECEIPT_URL, deps(pages(moved), fakeChain({ fileHtml: html, checks }), { recheckSources: true }));
  assert.equal(toPublic.sources[0].quoteFound, true, toPublic.problems.join("\n"));
});

// The page must be the one Flusso's operator sealed in the keeper's Receipt event: a publisher can
// write files under c/<id>/ itself (spec 6.7), and after withdrawing its circuit, rewrite them.
const AUTHORITY = "0x1111111111111111111111111111111111111111";

test("a receipt the publisher sealed itself is not a Flusso receipt", async () => {
  const { html, checks } = await receipt();
  const chain = fakeChain({ fileHtml: html, checks, seal: { files: ["index.html"], sha256s: [sha256(html)], sender: AUTHORITY, txHash: SEAL_TX } });
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), chain));
  assert.equal(report.issuedByFlusso, false);
  assert.ok(report.problems.some((problem) => /not sealed by Flusso/.test(problem)), report.problems.join("\n"));
});

test("a page with no seal is neither intact nor a Flusso receipt", async () => {
  const { html, checks } = await receipt();
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), fakeChain({ fileHtml: html, checks, seal: null })));
  assert.deepEqual([report.fileIntact, report.issuedByFlusso], [false, false]);
  assert.ok(report.problems.some((problem) => /no Receipt seal/.test(problem)), report.problems.join("\n"));
});

test("a file rewritten after it was sealed fails fileIntact, even when the registry holds the new one", async () => {
  const { html, checks } = await receipt();
  const rewritten = html.replace("Allbirds", "Allbirdz");
  const chain = fakeChain({ fileHtml: rewritten, checks, seal: { files: ["index.html"], sha256s: [sha256(html)], sender: OPERATOR, txHash: SEAL_TX } });
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: rewritten }), chain));
  assert.equal(report.fileIntact, false);
  assert.equal(report.issuedByFlusso, false);
  assert.ok(report.problems.some((problem) => /not the file Flusso sealed/.test(problem)), report.problems.join("\n"));
});

test("a seal that does not list this file does not cover it", async () => {
  const { html, checks } = await receipt();
  const chain = fakeChain({ fileHtml: html, checks, seal: { files: ["other.html"], sha256s: [sha256(html)], sender: OPERATOR, txHash: SEAL_TX } });
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), chain));
  assert.deepEqual([report.fileIntact, report.issuedByFlusso], [false, false]);
});

test("a receipt under another campaign's address is refused", async () => {
  const { html, checks } = await receipt();
  const elsewhere = "https://pub-2-1.tapekit.org/c/" + "ab".repeat(16) + "/index.html";
  const report = await verifyReceipt(elsewhere, deps(fakeFetch({ [elsewhere]: html }), fakeChain({ fileHtml: html, checks })));
  assert.deepEqual([report.fileIntact, report.issuedByFlusso], [false, false]);
  assert.ok(report.problems.some((problem) => /another campaign/.test(problem)), report.problems.join("\n"));
});

test("checks made under another rule circuit fail the replay", async () => {
  const { html, checks } = await receipt();
  const report = await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), fakeChain({ fileHtml: html, checks, rule: 43n })));
  assert.equal(report.checksReplayed, false);
  assert.ok(report.problems.some((problem) => /circuit #43/.test(problem)), report.problems.join("\n"));
});

test("the seal is looked up by the transaction Flusso recorded, else after the last check", async () => {
  const { html, checks } = await receipt();
  const chain = fakeChain({ fileHtml: html, checks });
  await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), chain, { sealTxOf: async (id) => (id === CAMPAIGN ? SEAL_TX : null) }));
  assert.deepEqual(chain.calls.find((call) => call[0] === "receiptSeal"), ["receiptSeal", KEEPER, CAMPAIGN, { sealTx: SEAL_TX, afterTx: checks.at(-1).txHash }]);
  const unrecorded = fakeChain({ fileHtml: html, checks });
  await verifyReceipt(RECEIPT_URL, deps(fakeFetch({ [RECEIPT_URL]: html }), unrecorded));
  assert.deepEqual(unrecorded.calls.find((call) => call[0] === "receiptSeal")[3], { sealTx: null, afterTx: checks.at(-1).txHash });
});
