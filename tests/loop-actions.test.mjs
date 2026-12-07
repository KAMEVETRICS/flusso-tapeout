import assert from "node:assert/strict";
import test from "node:test";
import { ClaimRepairError } from "../lib/claim-repair.ts";
import { createLoopActions } from "../lib/loop/actions.ts";
import { measureCampaign } from "../lib/loop/measure.ts";
import { summarizeProof } from "../lib/proof.ts";

const NOW = new Date("2026-11-27T12:00:00.000Z");
const daysAgo = (n) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const STRICT = { maxUnsupported: 0, maxConflicts: 0, maxTimeSensitive: 1, requirePrimary: true, allowStale: false, requireAgent: true };
const OPINION = { agrees: true, reason: "ok", model: "m" };
const ARCHIVED = { snapshotUrl: "https://web.archive.org/web/1/x", sectionHash: "0x01" };

const FOAM = "Our runner uses sugarcane-based foam in the midsole.";
const WASH = "Every pair is machine washable at 30 degrees.";
const MATERIALS = "## Materials\n" + FOAM + " " + WASH;

function source(id, overrides = {}) {
  return { id, title: id, url: "https://brand.example/" + id, sourceType: "website", extractedText: MATERIALS, fetchedAt: daysAgo(1), fetchStatus: "fetched", wordCount: 20, completeness: "full", authority: "first-party", contentHash: "", ...overrides };
}
const ev = (sourceId, quote = FOAM) => ({ sourceId, sectionId: "", quote, locator: "", stance: "supports" });
function claim(id, status, overrides = {}) {
  return { id, text: "Claim " + id, contentUsedIn: "asset-1", claimKind: "capability", checkedAt: "", confidence: 70, status, resolutionStatus: "unresolved", repairAction: null, repairNote: "", repairedAt: null, recommendation: "", evidence: status === "unsupported" ? [] : [ev("src-1")], ...overrides };
}
function pack({ claims, sources = [source("src-1")] }) {
  return { brief: { brand: "Brand", website: "https://brand.example" }, sources, assets: [], visualBriefs: [], proofReport: summarizeProof(claims), agentPlan: { runId: "r" } };
}
const out = (decision, flags) => ({ decision, failClaims: false, failSources: false, failAgent: false, ...flags });

// Records calls; resolves every target the way the mode asks.
function fakeProvider({ judge = [], fail = null } = {}) {
  const calls = [];
  return {
    calls,
    async resolveClaims(p, options) {
      calls.push({ method: "resolveClaims", claimIds: options.claimIds, mode: options.mode });
      if (fail) throw fail;
      const ids = new Set(options.claimIds);
      const claims = p.proofReport.claims.map((c) => !ids.has(c.id) ? c : options.mode === "remove"
        ? { ...c, resolutionStatus: "repaired", repairAction: "removed", repairedAt: NOW.toISOString() }
        : { ...c, status: "supported", resolutionStatus: "repaired", repairAction: "replaced-with-supported", repairedAt: NOW.toISOString() });
      return { ...p, proofReport: summarizeProof(claims) };
    },
    async judgeEvidence(_p, claims, documents) {
      calls.push({ method: "judgeEvidence", claimIds: claims.map((c) => c.id), documentIds: documents.map((d) => d.id) });
      return judge;
    }
  };
}

function actionsWith(overrides = {}) {
  const refetched = [];
  const deps = {
    provider: fakeProvider(),
    refetch: async (s) => { refetched.push(s.id); return { ...s, fetchedAt: NOW.toISOString() }; },
    findEvidence: async () => [],
    regenerate: async () => { throw new Error("regenerate was not expected"); },
    limits: STRICT,
    staleDays: 30,
    now: () => NOW,
    ...overrides
  };
  return { actions: createLoopActions(deps), refetched };
}

test("repair targets unsupported and conflicting claims with prefer-replace", async () => {
  const provider = fakeProvider();
  const { actions } = actionsWith({ provider });
  const claims = [claim("u1", "unsupported"), claim("s1", "supported"), claim("c1", "conflict"), claim("u2", "unsupported"), claim("t1", "time-sensitive")];
  const result = await actions.repair(pack({ claims }), out("REPAIR", { failClaims: true }));
  assert.deepEqual(provider.calls, [{ method: "resolveClaims", claimIds: ["u1", "u2", "c1"], mode: "prefer-replace" }]);
  assert.equal(result.summary, "Claims: 3 sent to repair (2 unsupported, 1 conflicting); 3 rewritten with supported wording.");
  assert.equal(result.pack.proofReport.unsupported, 0);
});

test("excess time-sensitive claims are targeted lowest confidence first", async () => {
  const provider = fakeProvider();
  const { actions } = actionsWith({ provider });
  const claims = [claim("t80", "time-sensitive", { confidence: 80 }), claim("t40", "time-sensitive", { confidence: 40 }), claim("t60", "time-sensitive", { confidence: 60 })];
  await actions.repair(pack({ claims }), out("REPAIR", { failClaims: true }));
  assert.deepEqual(provider.calls[0].claimIds, ["t40", "t60"], "one time-sensitive claim is allowed, so the two least confident go");
});

test("strip removes exactly the failing claims", async () => {
  const provider = fakeProvider();
  const { actions } = actionsWith({ provider });
  const claims = [claim("u1", "unsupported"), claim("c1", "conflict"), claim("s1", "supported"), claim("t1", "time-sensitive")];
  const result = await actions.strip(pack({ claims }), out("STRIP", { failClaims: true }));
  assert.deepEqual(provider.calls, [{ method: "resolveClaims", claimIds: ["u1", "c1"], mode: "remove" }]);
  assert.deepEqual(result.pack.proofReport.claims.map((c) => c.repairAction), ["removed", "removed", null, null]);
  assert.equal(result.summary, "Claims: 2 sent to strip (1 unsupported, 1 conflicting); 2 removed.");
});

test("a category within its limit is left alone", async () => {
  const provider = fakeProvider();
  const { actions } = actionsWith({ provider, limits: { ...STRICT, maxUnsupported: "any", maxTimeSensitive: "any" } });
  const claims = [claim("u1", "unsupported"), claim("c1", "conflict"), claim("t1", "time-sensitive"), claim("t2", "time-sensitive")];
  await actions.strip(pack({ claims }), out("STRIP", { failClaims: true }));
  assert.deepEqual(provider.calls[0].claimIds, ["c1"]);
});

test("a stale source is re-fetched, and a quote that vanished makes its claim unsupported", async () => {
  const stale = source("src-old", { fetchedAt: daysAgo(45) });
  const kept = claim("k1", "supported", { evidence: [ev("src-old", FOAM)], secondOpinion: OPINION, archive: ARCHIVED });
  const lost = claim("k2", "supported", { evidence: [ev("src-old", WASH)], secondOpinion: OPINION, archive: ARCHIVED });
  const fresh = claim("k3", "supported", { evidence: [ev("src-1", FOAM)], secondOpinion: OPINION, archive: ARCHIVED });
  const { actions, refetched } = actionsWith({
    limits: { ...STRICT, requirePrimary: false },
    refetch: async (s) => { refetched.push(s.id); return { ...s, extractedText: "## Materials\n" + FOAM, wordCount: 9, fetchedAt: NOW.toISOString() }; }
  });
  const result = await actions.repair(pack({ claims: [kept, lost, fresh], sources: [stale, source("src-1")] }), out("REPAIR", { failSources: true }));
  assert.deepEqual(refetched, ["src-old"], "only the stale source is re-fetched");
  const refreshed = result.pack.sources.find((s) => s.id === "src-old");
  assert.equal(refreshed.fetchedAt, NOW.toISOString());
  assert.equal(refreshed.extractedText, "## Materials\n" + FOAM);
  const [r1, r2, r3] = result.pack.proofReport.claims;
  assert.equal(r1.status, "supported");
  assert.equal(r1.evidence[0].sectionId, "src-old#materials", "the quote is located in the re-fetched text");
  assert.deepEqual(r1.secondOpinion, OPINION, "the same quote keeps its second opinion");
  assert.equal(r1.archive, undefined, "the section changed, so it is archived and hashed again");
  assert.equal(r2.status, "unsupported");
  assert.equal(r2.resolutionStatus, "unresolved");
  assert.deepEqual(r2.evidence, []);
  assert.equal(r2.secondOpinion, undefined);
  assert.match(r2.recommendation, /no longer contains the quoted passage/);
  assert.deepEqual(r3, fresh, "a claim citing only fresh sources is untouched");
  assert.equal(result.summary, "Sources: re-fetched 1 stale source; 1 quote no longer appears, so 1 claim is now unsupported.");
  assert.equal(measureCampaign(result.pack, { now: NOW, staleDays: 30 }).stale, false);
});

test("a failed re-fetch keeps the old source and its claims", async () => {
  const stale = source("src-old", { fetchedAt: daysAgo(45) });
  const k1 = claim("k1", "supported", { evidence: [ev("src-old", FOAM)] });
  const { actions } = actionsWith({
    limits: { ...STRICT, requirePrimary: false },
    refetch: async (s) => ({ ...s, extractedText: "Source fetch failed: HTTP 503", fetchStatus: "failed", wordCount: 0, completeness: "failed", fetchedAt: NOW.toISOString() })
  });
  const before = pack({ claims: [k1], sources: [stale] });
  const result = await actions.repair(before, out("REPAIR", { failSources: true }));
  assert.deepEqual(result.pack.sources, before.sources);
  assert.deepEqual(result.pack.proofReport.claims, before.proofReport.claims);
  assert.equal(result.summary, "Sources: could not re-fetch 1 stale source (src-old: Source fetch failed: HTTP 503).");
});

test("claims backed only by secondary sources get a primary source when one is found", async () => {
  const blog = source("src-blog", { authority: "third-party", sourceType: "web-search", url: "https://blog.example/post", extractedText: "A blogger says the runner uses sugarcane-based foam in the midsole." });
  const k1 = claim("k1", "supported", { evidence: [ev("src-blog", "the runner uses sugarcane-based foam in the midsole")], secondOpinion: OPINION, archive: ARCHIVED });
  const k2 = claim("k2", "time-sensitive", { evidence: [ev("src-blog", "the runner uses sugarcane-based foam in the midsole")] });
  const provider = fakeProvider({ judge: [
    { claimId: "k1", verdict: "supported", evidenceDocumentId: "k1-doc-1", evidenceExcerpt: FOAM, confidence: 90, note: "" },
    { claimId: "k2", verdict: "supported", evidenceDocumentId: "k2-doc-1", evidenceExcerpt: FOAM, confidence: 80, note: "" }
  ] });
  const findEvidence = async (claims) => claims.flatMap((c) => [
    { id: c.id + "-doc-1", claimId: c.id, url: "https://shop.brand.example/materials", title: "Materials", text: FOAM },
    { id: c.id + "-doc-2", claimId: c.id, url: "https://other.example/review", title: "Review", text: FOAM }
  ]);
  const { actions } = actionsWith({ provider, findEvidence, limits: { ...STRICT, allowStale: true } });
  const result = await actions.repair(pack({ claims: [k1, k2], sources: [blog] }), out("REPAIR", { failSources: true }));
  assert.deepEqual(provider.calls, [{ method: "judgeEvidence", claimIds: ["k1", "k2"], documentIds: ["k1-doc-1", "k2-doc-1"] }], "only the brand's own pages are judged");
  const [r1, r2] = result.pack.proofReport.claims;
  const cited = result.pack.sources.find((s) => s.id === r1.evidence[0].sourceId);
  assert.equal(cited.authority, "first-party");
  assert.equal(r1.status, "supported");
  assert.equal(r1.secondOpinion, undefined, "new evidence is checked again");
  assert.equal(r1.archive, undefined);
  assert.equal(r2.status, "time-sensitive", "a time-sensitive claim stays time-sensitive");
  assert.equal(measureCampaign(result.pack, { now: NOW, staleDays: 30 }).missingPrimary, false);
  assert.equal(result.summary, "Sources: found a primary source for 2 of 2 claims backed only by secondary sources.");
});

test("sources strip removes claims whose only evidence is stale or secondary", async () => {
  const stale = source("src-old", { fetchedAt: daysAgo(45) });
  const blog = source("src-blog", { authority: "third-party", sourceType: "web-search", url: "https://blog.example/post" });
  const onlyStale = claim("k1", "supported", { evidence: [ev("src-old")] });
  const mixed = claim("k2", "supported", { evidence: [ev("src-old"), ev("src-1")], secondOpinion: OPINION, archive: ARCHIVED });
  const onlySecondary = claim("k3", "supported", { evidence: [ev("src-blog")] });
  const clean = claim("k4", "supported");
  const provider = fakeProvider();
  const { actions } = actionsWith({ provider });
  const result = await actions.strip(pack({ claims: [onlyStale, mixed, onlySecondary, clean], sources: [stale, source("src-1"), blog] }), out("STRIP", { failSources: true }));
  assert.deepEqual(provider.calls, [{ method: "resolveClaims", claimIds: ["k1", "k3"], mode: "remove" }]);
  const byId = Object.fromEntries(result.pack.proofReport.claims.map((c) => [c.id, c]));
  assert.deepEqual(byId.k2.evidence.map((e) => e.sourceId), ["src-1"], "the stale quote is dropped, the fresh one kept");
  assert.equal(byId.k2.secondOpinion, undefined);
  assert.deepEqual(byId.k4, clean);
  const m = measureCampaign(result.pack, { now: NOW, staleDays: 30 });
  assert.deepEqual([m.stale, m.missingPrimary], [false, false]);
  assert.equal(result.summary, "Sources: dropped stale evidence from 1 claim; 2 sent to strip (only stale or secondary evidence); 2 removed.");
});

test("repair with failAgent regenerates the campaign", async () => {
  const provider = fakeProvider();
  const regenerated = pack({ claims: [claim("n1", "supported")] });
  const { actions } = actionsWith({ provider, regenerate: async () => regenerated });
  const result = await actions.repair(pack({ claims: [claim("u1", "unsupported")] }), out("REPAIR", { failAgent: true, failClaims: true }));
  assert.equal(result.pack, regenerated);
  assert.deepEqual(provider.calls, [], "the old claims are not repaired; the next check measures the new campaign");
  assert.equal(result.summary, "Agent: ran the evidence agent again and regenerated the campaign with its plan.");
});

test("strip with only failAgent changes nothing", async () => {
  const provider = fakeProvider();
  const { actions } = actionsWith({ provider });
  const before = pack({ claims: [claim("s1", "supported")] });
  const result = await actions.strip(before, out("STRIP", { failAgent: true }));
  assert.equal(result.pack, before);
  assert.deepEqual(provider.calls, []);
  assert.equal(result.summary, "Agent: nothing to strip.");
});

test("a provider error propagates so the loop can run the action again", async () => {
  const { actions } = actionsWith({ provider: fakeProvider({ fail: new Error("connect ETIMEDOUT") }) });
  await assert.rejects(actions.repair(pack({ claims: [claim("u1", "unsupported")] }), out("REPAIR", { failClaims: true })), /ETIMEDOUT/);
});

test("a repair that rewrites nothing is reported, not thrown", async () => {
  const { actions } = actionsWith({ provider: fakeProvider({ fail: new ClaimRepairError(["asset-1: kept u1 after removing it"]) }) });
  const before = pack({ claims: [claim("u1", "unsupported")] });
  const result = await actions.repair(before, out("REPAIR", { failClaims: true }));
  assert.equal(result.pack, before);
  assert.equal(result.summary, "Claims: 1 sent to repair (1 unsupported); no post could be rewritten (asset-1: kept u1 after removing it).");
});

test("each action runs only for its own decision", async () => {
  const { actions } = actionsWith();
  const p = pack({ claims: [claim("u1", "unsupported")] });
  await assert.rejects(actions.repair(p, out("STRIP", { failClaims: true })), /REPAIR/);
  await assert.rejects(actions.strip(p, out("REPAIR", { failClaims: true })), /STRIP/);
});
