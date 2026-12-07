import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
import { measureCampaign } from "../lib/loop/measure.ts";
import { summarizeProof } from "../lib/proof.ts";

const NOW = new Date("2026-11-27T12:00:00.000Z");
const daysAgo = (n) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const OPTIONS = { now: NOW, staleDays: 30 };

function source(id, overrides = {}) {
  return { id, title: id, url: "https://example.com/" + id, sourceType: "website", extractedText: "text", fetchedAt: daysAgo(1), fetchStatus: "fetched", wordCount: 10, completeness: "full", authority: "first-party", contentHash: "", ...overrides };
}
function claim(id, status, overrides = {}) {
  return {
    id, text: "Claim " + id, contentUsedIn: "asset-1", claimKind: status === "editorial" ? "framing" : "product-fact", checkedAt: daysAgo(0), confidence: 80,
    status, resolutionStatus: "unresolved", repairAction: null, repairNote: "", repairedAt: null,
    evidence: status === "unsupported" || status === "editorial" ? [] : [{ sourceId: "src-1", sectionId: "", quote: "a quote long enough to match", locator: "", stance: "supports" }],
    recommendation: "", ...overrides
  };
}
function pack({ claims = [], sources = [source("src-1")], agentPlan = { runId: "r" } } = {}) {
  return { sources, proofReport: summarizeProof(claims), agentPlan };
}

test("an all-editorial campaign measures zero everywhere", () => {
  const p = pack({ claims: [claim("c1", "editorial"), claim("c2", "editorial")] });
  assert.deepEqual(measureCampaign(p, OPTIONS), { unsupported: 0, conflicts: 0, timeSensitive: 0, missingPrimary: false, stale: false, agentMissing: false });
});

test("a campaign with no claims at all measures zero everywhere", () => {
  assert.deepEqual(measureCampaign(pack({ claims: [] }), OPTIONS), { unsupported: 0, conflicts: 0, timeSensitive: 0, missingPrimary: false, stale: false, agentMissing: false });
});

test("removed claims are not counted", () => {
  const removed = { resolutionStatus: "repaired", repairAction: "removed", repairedAt: daysAgo(0) };
  const p = pack({
    claims: [claim("c1", "unsupported", removed), claim("c2", "conflict", removed), claim("c3", "supported", removed)],
    sources: [source("src-1", { authority: "third-party", sourceType: "web-search", fetchedAt: daysAgo(90) })]
  });
  assert.deepEqual(measureCampaign(p, OPTIONS), { unsupported: 0, conflicts: 0, timeSensitive: 0, missingPrimary: false, stale: false, agentMissing: false });
});

test("evidence from secondary sources only sets missingPrimary", () => {
  const secondary = pack({ claims: [claim("c1", "supported")], sources: [source("src-1", { authority: "third-party", sourceType: "web-search" })] });
  assert.equal(measureCampaign(secondary, OPTIONS).missingPrimary, true);
  for (const primary of [{ authority: "first-party", sourceType: "website" }, { authority: "user-supplied", sourceType: "uploaded-document" }, { authority: "third-party", sourceType: "primary-doc" }]) {
    assert.equal(measureCampaign(pack({ claims: [claim("c1", "supported")], sources: [source("src-1", primary)] }), OPTIONS).missingPrimary, false, JSON.stringify(primary));
  }
});

test("a claim with one primary and one secondary source is not missing a primary source", () => {
  const both = claim("c1", "supported", { evidence: [{ sourceId: "src-1", sectionId: "", quote: "q", locator: "", stance: "supports" }, { sourceId: "src-2", sectionId: "", quote: "q", locator: "", stance: "supports" }] });
  const p = pack({ claims: [both], sources: [source("src-1", { authority: "third-party", sourceType: "search-result" }), source("src-2")] });
  assert.equal(measureCampaign(p, OPTIONS).missingPrimary, false);
});

test("a 31-day-old source is stale at 30 days, and a 29-day-old one is not", () => {
  assert.equal(measureCampaign(pack({ claims: [claim("c1", "supported")], sources: [source("src-1", { fetchedAt: daysAgo(31) })] }), OPTIONS).stale, true);
  assert.equal(measureCampaign(pack({ claims: [claim("c1", "supported")], sources: [source("src-1", { fetchedAt: daysAgo(29) })] }), OPTIONS).stale, false);
  // An old source nobody cites does not make the campaign stale.
  assert.equal(measureCampaign(pack({ claims: [claim("c1", "supported")], sources: [source("src-1"), source("src-9", { fetchedAt: daysAgo(400) })] }), OPTIONS).stale, false);
});

test("a null agent plan sets agentMissing", () => {
  assert.equal(measureCampaign(pack({ agentPlan: null }), OPTIONS).agentMissing, true);
  assert.equal(measureCampaign(pack({ agentPlan: { runId: "r" } }), OPTIONS).agentMissing, false);
});

test("counts match summarizeProof for output_examples/campaigns/allbirds-nightshift.json", () => {
  const { pack: allbirds } = JSON.parse(readFileSync(new URL("../output_examples/campaigns/allbirds-nightshift.json", import.meta.url), "utf8"));
  const proof = summarizeProof(allbirds.proofReport.claims);
  const m = measureCampaign(allbirds, OPTIONS);
  assert.deepEqual([m.unsupported, m.conflicts, m.timeSensitive], [proof.unsupported, proof.conflicts, proof.timeSensitive]);
  assert.equal(typeof m.missingPrimary, "boolean");
  assert.equal(m.agentMissing, allbirds.agentPlan == null);
});
