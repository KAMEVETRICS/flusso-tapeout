/* global Response, structuredClone, TextEncoder, console */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
import vm from "node:vm";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, parseAbi } from "viem";
import { encodeInputs, N_IN, N_OUT, N_STATE } from "../lib/circuit/encoding.ts";
import { packBits, stepNetlist, toHex, unpackBits, fromHex } from "../lib/circuit/netlist.ts";
import { buildRuleNetlist, PRESETS } from "../lib/circuit/rule.ts";
import { assetBodyText } from "../lib/deliverable-text.ts";
import { createSimulatorKeeper } from "../lib/loop/simulator-keeper.ts";
import { summarizeProof } from "../lib/proof.ts";
import { deliverableHashes, normalizeDeliverable } from "../lib/receipt/hash.ts";
import { buildReceiptModel } from "../lib/receipt/model.ts";
import { renderIndexHtml, renderReceiptHtml } from "../lib/receipt/render.ts";
import { CHECKED_TOPIC, verifierScript } from "../lib/receipt/verifier-script.ts";

const { pack: SAMPLE } = JSON.parse(readFileSync(new URL("../output_examples/campaigns/allbirds-nightshift.json", import.meta.url), "utf8"));
const CAMPAIGN = "0f6b1c2d3e4f40718293a4b5c6d7e8f9";
const PUBLISHER = { name: "Allbirds", website: "https://www.allbirds.com", xHandle: "@allbirds", kind: "brand", wallet: "0x1111111111111111111111111111111111111111" };
const CHAIN = { processor: "0x2222222222222222222222222222222222222222", keeper: "0x3333333333333333333333333333333333333333", ruleCircuitId: "42", checkInputVersion: 1, rpcUrl: "https://rpc.xlayer.tech" };
const REMOVED_TEXT = "Allbirds shoes cure insomnia overnight.";
const REMOVED_QUOTE = "sleep better than ever before in every pair";
const STATEMENT = "This receipt shows that the publisher's rule (circuit #42 on X Layer) was applied to the measurements below at every check, and that the campaign passed it. It does not prove every claim is true: if a source is wrong, a claim that quotes it is wrong too. Opinions and framing are labelled editorial and are not fact-checked. The publisher's name, website and X handle are self-declared and were not verified.";
const CLEAN = { unsupported: 0, conflicts: 0, timeSensitive: 0, missingPrimary: false, stale: false, agentMissing: false };

function samplePack() {
  const pack = structuredClone(SAMPLE);
  const claims = pack.proofReport.claims;
  claims[0].archive = { snapshotUrl: "https://web.archive.org/web/20261127000000/https://www.allbirds.com/products/mens-cruiser", sectionHash: "0x" + "aa".repeat(32) };
  claims[0].secondOpinion = { agrees: true, reason: "The page says so.", model: "anthropic/claude-sonnet-5.5" };
  Object.assign(claims[3], { text: REMOVED_TEXT, evidence: [{ sourceId: "src-site-page-5", sectionId: "", quote: REMOVED_QUOTE, locator: "", stance: "supports" }], resolutionStatus: "repaired", repairAction: "removed", repairNote: "No source says this.", repairedAt: "2026-11-27T10:00:00.000Z" });
  Object.assign(claims[4], { status: "supported", resolutionStatus: "repaired", repairAction: "replaced-with-supported", repairedAt: "2026-11-27T10:00:00.000Z", evidence: claims[0].evidence });
  Object.assign(claims[6], { status: "conflict", text: "Allbirds runners won the 2026 Boston marathon.", resolutionStatus: "repaired", repairAction: "removed", repairedAt: "2026-11-27T10:00:00.000Z" });
  pack.proofReport = summarizeProof(claims);
  return pack;
}

// Two checks through the strict rule: one failing, one passing.
async function sampleChecks() {
  const keeper = createSimulatorKeeper(PRESETS.strict);
  const measurements = [{ ...CLEAN, unsupported: 3 }, CLEAN];
  const checks = [];
  for (const m of measurements) {
    const chain = await keeper.check(CAMPAIGN, encodeInputs(m));
    checks.push({ attempt: chain.attempt, measurements: m, inputBits: chain.inputBits, output: chain.output, txHash: chain.txHash, action: null });
  }
  return checks;
}

async function sampleModel(overrides = {}) {
  return buildReceiptModel({ campaignId: CAMPAIGN, pack: samplePack(), publisher: PUBLISHER, subject: "Allbirds", checks: await sampleChecks(), limits: PRESETS.strict, chain: CHAIN, createdAt: "2026-11-27T09:00:00.000Z", publishedAt: "2026-11-27T11:00:00.000Z", ...overrides });
}
const receiptData = (html) => JSON.parse(html.match(/<script type="application\/json" id="receipt-data">([\s\S]*?)<\/script>/)[1]);

test("CRLF, trailing spaces and NFC variants hash the same", () => {
  const a = deliverableHashes("Line one  \r\nLine two\t\r\n\r\n");
  const b = deliverableHashes("Line one\nLine two");
  assert.deepEqual(a, b);
  assert.match(a.full, /^0x[0-9a-f]{64}$/);
  assert.equal(normalizeDeliverable("  keeps leading space\r\nnext\rline  "), "  keeps leading space\nnext\nline");
});

test("composed and decomposed é hash the same, and emoji survive", () => {
  assert.equal(normalizeDeliverable("Café 🚀"), "Café 🚀");
  assert.deepEqual(deliverableHashes("Café 🚀"), deliverableHashes("Café 🚀"));
  assert.notDeepEqual(deliverableHashes("Café 🚀").full, deliverableHashes("Café").full);
});

test("the text-only hash ignores rewritten links", () => {
  const original = deliverableHashes("Read more https://www.allbirds.com/runners?utm_source=x today");
  const shortened = deliverableHashes("Read more https://t.co/abc123 today");
  assert.equal(original.textOnly, shortened.textOnly);
  assert.notEqual(original.full, shortened.full);
});

test("deliverable hashes cover the text Flusso hands over for each post", async () => {
  const model = await sampleModel();
  const pack = samplePack();
  assert.deepEqual(model.deliverables.map((d) => d.id), pack.assets.map((a) => a.id));
  for (const [index, asset] of pack.assets.entries()) {
    assert.deepEqual({ full: model.deliverables[index].full, textOnly: model.deliverables[index].textOnly }, deliverableHashes(assetBodyText(asset)));
  }
});

test("the receipt has no external resources", async () => {
  const html = renderReceiptHtml(await sampleModel());
  for (const banned of ["<script src", "<link", "@import", "url(http", "<img src=\"http", "<iframe"]) {
    assert.equal(html.toLowerCase().includes(banned), false, banned);
  }
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<meta name="viewport"/);
});

test("removed claim text never appears; only counts do", async () => {
  const model = await sampleModel();
  const html = renderReceiptHtml(model);
  for (const secret of [REMOVED_TEXT, REMOVED_QUOTE, "Boston marathon", "No source says this."]) {
    assert.equal(html.includes(secret), false, secret);
  }
  assert.deepEqual(model.changed, { replaced: 1, removedByReason: { unsupported: 1, "conflicting evidence": 1 } });
  assert.equal(model.claims.length, 5, "claims 1, 2, 3, 5 (replaced) and 6 remain");
  assert.match(html, /2 claims were removed/);
});

// REPAIR can give several claims the same words; a test receipt listed one sentence three times.
test("a supported claim in the same words is listed once; claims that count towards the rule are not merged", async () => {
  const pack = samplePack();
  const claims = pack.proofReport.claims;
  const twin = (index, status) => ({ ...claims[index], id: claims[index].id + "-twin", text: claims[index].text.toUpperCase() + " ", status });
  pack.proofReport = summarizeProof([...claims, twin(0, "supported"), { ...twin(1, "unsupported"), resolutionStatus: "unresolved" }, { ...claims[1], id: "claim-2-again", status: "unsupported", resolutionStatus: "unresolved" }]);
  const model = await sampleModel({ pack });
  const listed = (text) => model.claims.filter((claim) => claim.text.trim().toLowerCase() === text.trim().toLowerCase()).length;
  assert.equal(listed(claims[0].text), 1);
  assert.equal(model.claims.filter((claim) => claim.status === "unsupported").length, 2, "each still counts, so the verifier's totals match");
});

test("the self-declared statement is present", async () => {
  const html = renderReceiptHtml(await sampleModel());
  assert.ok(html.includes(STATEMENT));
  assert.match(html, /self-declared/i);
  assert.ok(html.includes(PUBLISHER.wallet));
});

test("a different subject prints the \"did not publish\" line", async () => {
  const creator = { name: "Coach Ada", website: null, xHandle: "@coachada", kind: "creator", wallet: "0x4444444444444444444444444444444444444444" };
  const html = renderReceiptHtml(await sampleModel({ publisher: creator }));
  assert.ok(html.includes("About Allbirds. Allbirds did not publish this campaign."));
  assert.equal(renderReceiptHtml(await sampleModel()).includes("did not publish this campaign"), false);
});

test("no payment details appear", async () => {
  const payer = "0x9999999999999999999999999999999999999999";
  const model = await sampleModel({ payment: { payer, amount: "12.50 USDT", txHash: "0x" + "cd".repeat(32) } });
  const html = renderReceiptHtml(model);
  assert.equal(/usdt|x402|refund/i.test(html), false);
  assert.equal(html.toLowerCase().includes(payer), false);
  assert.equal("payment" in model, false);
});

test("a campaign with no factual claims renders \"No factual claims\"", async () => {
  const pack = samplePack();
  pack.proofReport = summarizeProof(pack.proofReport.claims.map((claim) => ({ ...claim, status: "editorial", claimKind: "framing", resolutionStatus: "unresolved", repairAction: null })));
  const html = renderReceiptHtml(await sampleModel({ pack }));
  assert.match(html, /No factual claims/);
});

test("receipt-data JSON round-trips the model", async () => {
  const model = await sampleModel();
  model.goal = "Grow signups </script><script>alert(1)</script> & more";
  const html = renderReceiptHtml(model);
  assert.deepEqual(receiptData(html), model);
  assert.equal(html.includes("<script>alert(1)"), false, "model text cannot break out of the data block");
});

test("model text is escaped in the page", async () => {
  const model = await sampleModel();
  model.claims[0].text = "<img src=x onerror=alert(1)> \"quoted\"";
  model.claims[0].sourceUrl = "javascript:alert(1)";
  const html = renderReceiptHtml(model);
  assert.equal(html.includes("<img src=x"), false);
  assert.equal(html.includes("href=\"javascript:"), false);
});

test("the index lists every receipt, newest first, with relative links", () => {
  const html = renderIndexHtml(PUBLISHER, [
    { campaignId: "aa".repeat(16), title: "Spring launch", publishedAt: "2026-11-01T00:00:00.000Z" },
    { campaignId: "bb".repeat(16), title: "Runner newsletter", publishedAt: "2026-11-27T00:00:00.000Z" }
  ]);
  assert.ok(html.indexOf("Runner newsletter") < html.indexOf("Spring launch"));
  assert.ok(html.includes("href=\"c/" + "bb".repeat(16) + "/index.html\""));
  assert.equal(/<script src|<link|@import|url\(http/i.test(html), false);
});

// The verifier runs as the page's inline script. Here it runs in a VM against a fake X Layer RPC that
// steps the real rule netlist, and answers receipts with Checked logs built by viem.
const STEP_ABI = parseAbi([
  "function step(uint256 circuitId, bytes state, bytes input) view returns (bytes newState, bytes output)",
  "function netlist(uint256 circuitId) view returns (bytes)"
]);
function fakeRpc(model, { tamper = null } = {}) {
  const { netlist } = buildRuleNetlist(PRESETS.strict);
  const logs = new Map();
  let state = new Array(N_STATE).fill(0);
  for (const check of model.checks) {
    const { outputBits, nextStateBits } = stepNetlist(netlist, N_IN, N_OUT, check.inputBits, state);
    state = nextStateBits;
    const data = encodeAbiParameters([{ type: "uint8" }, { type: "uint256" }, { type: "bytes" }, { type: "bytes" }], [check.attempt, 42n, toHex(packBits(check.inputBits)), toHex(packBits(outputBits))]);
    logs.set(check.txHash, { address: CHAIN.keeper, topics: [CHECKED_TOPIC, "0x" + CAMPAIGN + "0".repeat(32)], data });
  }
  return async (_url, init) => {
    const { id, method, params } = JSON.parse(init.body);
    let result;
    if (method === "eth_getTransactionReceipt") {
      const log = logs.get(params[0]);
      result = log ? { transactionHash: params[0], status: "0x1", logs: [tamper?.log ? tamper.log(log) : log] } : null;
    } else if (method === "eth_call") {
      assert.equal(params[0].to.toLowerCase(), CHAIN.processor);
      const call = decodeFunctionData({ abi: STEP_ABI, data: params[0].data });
      if (call.functionName === "netlist") {
        result = encodeFunctionResult({ abi: STEP_ABI, functionName: "netlist", result: tamper?.netlist ?? toHex(netlist) });
      } else {
        const [, stateHex, inputHex] = call.args;
        const step = stepNetlist(netlist, N_IN, N_OUT, unpackBits(fromHex(inputHex), N_IN), unpackBits(fromHex(stateHex), N_STATE));
        result = encodeFunctionResult({ abi: STEP_ABI, functionName: "step", result: [toHex(packBits(step.nextStateBits)), toHex(packBits(step.outputBits))] });
      }
    } else {
      throw new Error("unexpected RPC method " + method);
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
  };
}
function runVerifier(model, fetchImpl) {
  const html = renderReceiptHtml(model);
  const data = html.match(/<script type="application\/json" id="receipt-data">([\s\S]*?)<\/script>/)[1];
  const document = { getElementById: (id) => (id === "receipt-data" ? { textContent: data } : null) };
  const context = vm.createContext({ document, fetch: fetchImpl, crypto: webcrypto, TextEncoder, console });
  vm.runInContext(verifierScript(), context);
  return context.FlussoVerifier;
}

test("the verifier replays every check through eth_call and ends in PUBLISH", async () => {
  const model = await sampleModel();
  const result = await runVerifier(model, fakeRpc(model)).verify();
  assert.equal(result.ok, true, result.lines.join("\n"));
  assert.match(result.lines.join("\n"), /PUBLISH/);
});

test("the verifier fails when the chain's circuit is not the one the limits build", async () => {
  const model = await sampleModel();
  const result = await runVerifier(model, fakeRpc(model, { tamper: { netlist: "0x00" } })).verify();
  assert.equal(result.ok, false);
});

test("the verifier fails when a logged check belongs to another campaign", async () => {
  const model = await sampleModel();
  const otherCampaign = { log: (log) => ({ ...log, topics: [log.topics[0], "0x" + "ee".repeat(16) + "0".repeat(32)] }) };
  const result = await runVerifier(model, fakeRpc(model, { tamper: otherCampaign })).verify();
  assert.equal(result.ok, false);
});

test("the verifier fails when the receipt states a decision the circuit did not make", async () => {
  const model = await sampleModel();
  model.checks[0].decision = "PUBLISH";
  const result = await runVerifier(model, fakeRpc(await sampleModel())).verify();
  assert.equal(result.ok, false);
});

test("the verifier hashes pasted text exactly like the server", async () => {
  const model = await sampleModel();
  const verifier = runVerifier(model, fakeRpc(model));
  const text = "Café 🚀  \r\nRead https://t.co/x now\r\n";
  assert.deepEqual({ ...(await verifier.hashes(text)) }, deliverableHashes(text));
  assert.equal(verifier.normalize("Café\r\n"), normalizeDeliverable("Café\r\n"));
});

test("the verifier fails when the RPC cannot be reached", async () => {
  const model = await sampleModel();
  const result = await runVerifier(model, async () => { throw new Error("blocked"); }).verify();
  assert.equal(result.ok, false);
  assert.match(result.lines.join("\n"), /blocked/);
});

test("TextEncoder is available to the verifier", () => {
  assert.equal(typeof new TextEncoder().encode, "function");
});
