/* global structuredClone */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
import { APIConnectionError } from "openai";
import { EditorialRepairError, mergeEditorialRepairs } from "../lib/editorial-repair.ts";
import { createLoopActions } from "../lib/loop/actions.ts";
import { summarizeProof } from "../lib/proof.ts";
import { ModelContentProvider } from "../lib/provider.ts";
import { ContentAssetSchema } from "../lib/schemas.ts";

// Editorial checks ran only while the campaign was written. A claim repair or strip rewrites posts
// afterwards, and the quality scorecard found published campaigns with posts the checks would have
// stopped (an X post over 280 characters, an internal note). So the posts a claim fix rewrote are
// checked again, and their hard issues repaired once, before the loop's next check reads them.

const NOW = new Date("2026-12-02T12:00:00.000Z");
const STRICT = { maxUnsupported: 0, maxConflicts: 0, maxTimeSensitive: "any", requirePrimary: false, allowStale: true, requireAgent: false };
const post = (id, copy, extra = {}) => ContentAssetSchema.parse({ id, type: "post", platform: "LinkedIn", title: "", copy, cta: "", linkedClaims: [], ...extra });
const point = (n) => "Point " + n + ": the runner's foam midsole cushions every stride on long city walks without extra weight.";
const VOICE = { summary: "Plain and warm.", toneRules: [], preferredTerms: [], avoidTerms: [{ term: "synergy", reason: "jargon" }], sampleLines: [] };

function claim(id) {
  return { id, text: "Claim " + id, contentUsedIn: "a1", claimKind: "capability", checkedAt: "", confidence: 70, status: "unsupported", resolutionStatus: "unresolved", repairAction: null, repairNote: "", repairedAt: null, recommendation: "", evidence: [] };
}

function pack(first = {}) {
  return {
    brief: { brand: "Brand", website: "https://brand.example", platforms: ["LinkedIn", "X"] },
    voiceGuide: VOICE,
    sources: [],
    // a3 already says "synergy": it was never rewritten, so it is not the loop's to repair.
    assets: [post("a1", point(1), { linkedClaims: ["u1"], ...first }), post("a2", point(2)), post("a3", point(3) + " Pure synergy.")],
    visualBriefs: [],
    proofReport: summarizeProof([claim("u1")]),
    agentPlan: { runId: "r" }
  };
}

// Strips the claim and rewrites a1 to `rewrite`; an editorial repair sets a1's copy to `repair`.
function fakeProvider({ rewrite, repair = null }) {
  const calls = [];
  return {
    calls,
    async resolveClaims(p) {
      calls.push("resolveClaims");
      const claims = p.proofReport.claims.map((c) => ({ ...c, resolutionStatus: "repaired", repairAction: "removed", repairedAt: NOW.toISOString() }));
      return { ...p, assets: p.assets.map((a) => (a.id === "a1" ? { ...a, copy: rewrite } : a)), proofReport: summarizeProof(claims) };
    },
    async repairEditorialIssues(p, issues) {
      calls.push(["repairEditorialIssues", issues.map((issue) => issue.assetId + " " + issue.code)]);
      if (repair instanceof Error) throw repair;
      return { ...p, assets: p.assets.map((a) => (a.id === "a1" ? { ...a, copy: repair } : a)) };
    },
    async judgeEvidence() {
      return [];
    }
  };
}

function strip(provider, start = pack()) {
  const actions = createLoopActions({ provider, refetch: async (s) => s, findEvidence: async () => [], regenerate: async () => { throw new Error("not expected"); }, limits: STRICT, staleDays: 30, now: () => NOW });
  return actions.strip(start, { decision: "STRIP", failClaims: true, failSources: false, failAgent: false });
}

const STRIPPED = "Claims: 1 sent to strip (1 unsupported); 1 removed.";
const copyOf = (result, id) => result.pack.assets.find((a) => a.id === id).copy;

test("a rewritten post's hard editorial issue is repaired once; untouched posts are left alone", async () => {
  const provider = fakeProvider({ rewrite: point(1).replace("cushions", "brings synergy to"), repair: point(1) + " Light, too." });
  const result = await strip(provider);
  assert.deepEqual(provider.calls, ["resolveClaims", ["repairEditorialIssues", ["a1 voice-avoid-term"]]]);
  assert.equal(copyOf(result, "a1"), point(1) + " Light, too.");
  assert.equal(copyOf(result, "a3"), point(3) + " Pure synergy.");
  assert.equal(result.summary, STRIPPED + " Editorial: 1 issue in rewritten posts (voice-avoid-term); repaired.");
});

test("clean rewrites, and soft style issues, need no editorial repair", async () => {
  const provider = fakeProvider({ rewrite: point(1) + " The supplied description covers the rest." });
  const result = await strip(provider);
  assert.deepEqual(provider.calls, ["resolveClaims"]);
  assert.equal(result.summary, STRIPPED);
});

test("an X short post a rewrite took over 280 characters becomes a thread, with no model call", async () => {
  const long = [point(1), point(2), point(3), point(4)].join(" ");
  assert.ok(long.length > 280);
  const provider = fakeProvider({ rewrite: long });
  const result = await strip(provider, pack({ platform: "X" }));
  assert.deepEqual(provider.calls, ["resolveClaims"]);
  const a1 = result.pack.assets.find((a) => a.id === "a1");
  assert.equal(a1.contentFormat, "thread");
  assert.ok(a1.threadPosts.length >= 3 && a1.threadPosts.every((p) => p.length <= 280));
  assert.equal(a1.threadPosts.join(" "), long);
  assert.equal(result.summary, STRIPPED);
});

test("a repair that leaves an issue is reported; one that leaves more is not used", async () => {
  const rewrite = point(1).replace("cushions", "brings synergy to");
  const left = await strip(fakeProvider({ rewrite, repair: rewrite + " Still synergy." }));
  assert.equal(copyOf(left, "a1"), rewrite + " Still synergy.");
  assert.equal(left.summary, STRIPPED + " Editorial: 1 issue in rewritten posts (voice-avoid-term); 1 left after repair (voice-avoid-term).");
  const worse = await strip(fakeProvider({ rewrite, repair: rewrite + " TODO: check." }));
  assert.equal(copyOf(worse, "a1"), rewrite);
  assert.equal(worse.summary, STRIPPED + " Editorial: 1 issue in rewritten posts (voice-avoid-term); the repair left more, so it was not used.");
});

test("a repair the model got wrong keeps the claim fix; a provider error propagates", async () => {
  const rewrite = point(1).replace("cushions", "brings synergy to");
  const kept = await strip(fakeProvider({ rewrite, repair: new EditorialRepairError("returned an unknown post ID") }));
  assert.equal(copyOf(kept, "a1"), rewrite);
  assert.equal(kept.summary, STRIPPED + " Editorial: 1 issue in rewritten posts (voice-avoid-term); not repaired (returned an unknown post ID).");
  await assert.rejects(strip(fakeProvider({ rewrite, repair: new Error("connection reset") })), /connection reset/);
});

test("merging an editorial repair takes the words and keeps the post's place in the campaign", () => {
  const original = post("a1", "old", { title: "Old", cta: "Join", linkedClaims: ["c1"], contentItemId: "m1", calendarItemId: "cal-1" });
  const words = { id: "a1", title: "New", copy: "new copy", cta: "", threadPosts: [], article: null, slides: [], videoScript: null, platform: "X", contentFormat: "article", contentItemId: "other", linkedClaims: [] };
  const [merged] = mergeEditorialRepairs([original], [words], new Set(["a1"]));
  assert.deepEqual([merged.title, merged.copy, merged.cta], ["New", "new copy", "Join"], "an empty CTA keeps the old one");
  assert.deepEqual([merged.platform, merged.contentFormat, merged.contentItemId, merged.calendarItemId, merged.linkedClaims], ["LinkedIn", "short-post", "m1", "cal-1", ["c1"]]);
  assert.throws(() => mergeEditorialRepairs([original], [{ ...words, id: "a9" }], new Set(["a1"])), (error) => error instanceof EditorialRepairError && /unknown/.test(error.message));
  assert.throws(() => mergeEditorialRepairs([original, post("a2", "x")], [words], new Set(["a1", "a2"])), (error) => error instanceof EditorialRepairError && /omitted a2/.test(error.message));
});

// The quality baseline: a claim fix took a fee figure out and left "Check current conditions: <link>".
// A rewritten post under 12 words, or under half its words before the fix, goes to the editorial repair.
test("a rewrite that guts a post goes to the editorial repair", async () => {
  // 10 of 16 words: more than half, but under 12.
  const gutted = fakeProvider({ rewrite: "Check the current fee conditions on the brand site: https://brand.example/fees", repair: point(1) + " Light, too." });
  const repaired = await strip(gutted);
  assert.deepEqual(gutted.calls, ["resolveClaims", ["repairEditorialIssues", ["a1 thin-rewrite"]]]);
  assert.equal(copyOf(repaired, "a1"), point(1) + " Light, too.");
  assert.equal(repaired.summary, STRIPPED + " Editorial: 1 issue in rewritten posts (thin-rewrite); repaired.");

  const long = { copy: [point(1), point(2), point(3)].join(" ") };
  const halved = fakeProvider({ rewrite: point(1), repair: point(1) });
  const left = await strip(halved, pack(long));
  assert.deepEqual(halved.calls[1], ["repairEditorialIssues", ["a1 thin-rewrite"]], "16 of 48 words");
  assert.equal(left.summary, STRIPPED + " Editorial: 1 issue in rewritten posts (thin-rewrite); 1 left after repair (thin-rewrite).");

  const trimmed = fakeProvider({ rewrite: point(1) + " " + point(2) });
  await strip(trimmed, pack(long));
  assert.deepEqual(trimmed.calls, ["resolveClaims"], "32 of 48 words is a trim, not a gutting");

  const grown = fakeProvider({ rewrite: "Foam that cushions long city walks." });
  await strip(grown, pack({ copy: "Foam for city walks." }));
  assert.deepEqual(grown.calls, ["resolveClaims"], "a short post the rewrite made longer was not gutted");
});

test("the thin-rewrite message says how far the post fell", async () => {
  const gutted = fakeProvider({ rewrite: "Check the current fee conditions on the brand site: https://brand.example/fees", repair: point(1) });
  let seen;
  const provider = { ...gutted, async repairEditorialIssues(p, issues) { seen = issues; return gutted.repairEditorialIssues(p, issues); } };
  await strip(provider);
  assert.match(seen[0].message, /from 16 to 10 words/);
});

// The provider's side, with a fake model.
const { pack: ALLBIRDS } = JSON.parse(readFileSync(new URL("../output_examples/campaigns/allbirds-nightshift.json", import.meta.url), "utf8"));

test("the editorial repair sends only the posts with issues, in the brand's voice, and adds no new facts", async () => {
  const requests = [];
  const client = {
    baseURL: "http://fake.local/v1",
    chat: { completions: { parse: async (body) => {
      requests.push(body);
      const input = JSON.parse(body.messages.at(-1).content);
      const assetRepairs = input.rejectedAssets.map((asset) => ({ ...asset, copy: "Fixed copy for " + asset.id + "." }));
      return { model: "fake-model", usage: { prompt_tokens: 1, completion_tokens: 1 }, choices: [{ message: { parsed: { assetRepairs }, refusal: null } }] };
    } } }
  };
  const provider = new ModelContentProvider({ id: "openrouter", label: "fake", client, model: "fake-model", agentModel: "fake-model" });
  const start = { ...ALLBIRDS, voiceGuide: VOICE };
  const target = start.assets[1];
  const result = await provider.repairEditorialIssues(start, [{ assetId: target.id, code: "internal-note", message: "Remove an internal ID from client-facing copy." }]);
  assert.equal(requests.length, 1);
  const input = JSON.parse(requests[0].messages.at(-1).content);
  assert.deepEqual(input.rejectedAssets.map((asset) => asset.id), [target.id]);
  assert.match(input.qualityGateFeedback, new RegExp(target.id + " Remove an internal ID"));
  const prompt = JSON.stringify(requests[0].messages);
  assert.match(prompt, /Add no new facts, figures, names or claims/);
  assert.match(prompt, /synergy/, "the voice guide goes with it");
  assert.equal(result.assets.find((asset) => asset.id === target.id).copy, "Fixed copy for " + target.id + ".");
  for (const asset of result.assets.filter((asset) => asset.id !== target.id)) assert.deepEqual(asset, start.assets.find((a) => a.id === asset.id));
});

test("a gutted post may be rebuilt from the campaign's supported statements, and only those", async () => {
  const requests = [];
  const client = {
    baseURL: "http://fake.local/v1",
    chat: { completions: { parse: async (body) => {
      requests.push(body);
      const input = JSON.parse(body.messages.at(-1).content);
      return { model: "fake-model", usage: { prompt_tokens: 1, completion_tokens: 1 }, choices: [{ message: { parsed: { assetRepairs: input.rejectedAssets }, refusal: null } }] };
    } } }
  };
  const provider = new ModelContentProvider({ id: "openrouter", label: "fake", client, model: "fake-model", agentModel: "fake-model" });
  const target = ALLBIRDS.assets[2];
  // claim-1 was taken out of the posts: it is not offered.
  const start = structuredClone(ALLBIRDS);
  Object.assign(start.proofReport.claims[0], { resolutionStatus: "repaired", repairAction: "removed" });
  await provider.repairEditorialIssues(start, [{ assetId: target.id, code: "thin-rewrite", message: "Rebuild it." }]);
  const input = JSON.parse(requests[0].messages.at(-1).content);
  const supported = ALLBIRDS.proofReport.claims.filter((claim) => claim.status === "supported" && claim.id !== "claim-1").map((claim) => claim.text);
  assert.equal(supported.length, 3);
  assert.deepEqual(input.supportedStatements, supported);
  const prompt = JSON.stringify(requests[0].messages);
  assert.match(prompt, /Add no new facts, figures, names or claims beyond supportedStatements/);
  assert.match(prompt, /never leave only a pointer to a link/);
});

test("an unreachable model is the provider's error, so the loop retries; a bad answer is an EditorialRepairError", async () => {
  const clientAnswering = (parse) => new ModelContentProvider({ id: "openrouter", label: "fake", client: { baseURL: "http://fake.local/v1", chat: { completions: { parse } } }, model: "fake-model", agentModel: "fake-model" });
  const target = ALLBIRDS.assets[1];
  const issues = [{ assetId: target.id, code: "internal-note", message: "Remove an internal ID." }];
  const down = clientAnswering(async () => { throw new APIConnectionError({ message: "Connection error." }); });
  await assert.rejects(down.repairEditorialIssues(ALLBIRDS, issues), (error) => error instanceof APIConnectionError);
  const wrong = clientAnswering(async (body) => {
    const input = JSON.parse(body.messages.at(-1).content);
    const assetRepairs = input.rejectedAssets.map((asset) => ({ ...asset, id: "asset-99" }));
    return { model: "fake-model", usage: { prompt_tokens: 1, completion_tokens: 1 }, choices: [{ message: { parsed: { assetRepairs }, refusal: null } }] };
  });
  await assert.rejects(wrong.repairEditorialIssues(ALLBIRDS, issues), (error) => error instanceof EditorialRepairError && /unknown post ID/.test(error.message));
});
