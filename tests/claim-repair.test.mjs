import assert from "node:assert/strict";
import test from "node:test";
import { buildRepairUnits, ClaimRepairError, combinePostRepairs, linkPostsSaying } from "../lib/claim-repair.ts";

function claim(id, contentUsedIn = "", text = "The statement of " + id) {
  return { id, text, status: "unsupported", resolutionStatus: "unresolved", contentUsedIn };
}
function post(id, linkedClaims, text = {}) {
  return { id, title: "", copy: "", threadPosts: [], article: null, slides: [], videoScript: null, linkedClaims, ...text };
}

const targets = [claim("claim-1"), claim("claim-2", "visual-2")];
const assets = [
  post("asset-1", ["claim-1", "claim-9"]),
  post("asset-2", ["claim-1"]),
  post("asset-3", []),
  post("asset-4", ["claim-9"])
];
const visuals = [
  { id: "visual-2", assetId: "asset-3" },
  { id: "visual-4", assetId: "asset-4" }
];

function repair(linkedClaims, resolutions, visualIds = [], text = {}) {
  return {
    assetUpdate: { title: "Title", copy: "Rewritten", threadPosts: [], article: null, slides: [], videoScript: null, linkedClaims, ...text },
    visualBriefUpdates: visualIds.map((visualBriefId) => ({ visualBriefId, purpose: "", keyMessage: "", dataPoints: [], prompt: "", altText: "", sourceIds: ["src-docs"] })),
    claimResolutions: resolutions
  };
}

const DOCS_TEXT = "## Pricing\nThe Tree Runner costs $98 in the US and ships in five colours.";
const SOURCES = new Map([["src-docs", DOCS_TEXT]]);
const removed = (claimId) => ({ claimId, action: "removed", note: "Removed.", replacementText: null, sourceId: null, evidenceQuote: null, confidence: null });
const replaced = (claimId, sourceId = "src-docs", evidenceQuote = "The Tree Runner costs $98 in the US") => ({ claimId, action: "replaced-with-supported", note: "Replaced.", replacementText: "Backed text", sourceId, evidenceQuote, confidence: 90 });

test("makes one repair unit per post, including posts whose visual states the claim", () => {
  assert.deepEqual(buildRepairUnits(targets, assets, visuals), [
    { assetId: "asset-1", claimIds: ["claim-1"], visualIds: [] },
    { assetId: "asset-2", claimIds: ["claim-1"], visualIds: [] },
    { assetId: "asset-3", claimIds: ["claim-2"], visualIds: ["visual-2"] }
  ]);
});

test("repairs a claim only when every post carrying it agrees", () => {
  const units = buildRepairUnits(targets, assets, visuals);
  const { appliedRepairs, resolutions, failures } = combinePostRepairs(targets, [
    { unit: units[0], repair: repair(["claim-9"], [removed("claim-1")]) },
    { unit: units[1], repair: repair([], [removed("claim-1")]) },
    { unit: units[2], repair: repair(["claim-2"], [replaced("claim-2")], ["visual-2"]) }
  ], SOURCES, assets);
  assert.deepEqual([...appliedRepairs.keys()], ["asset-1", "asset-2", "asset-3"]);
  assert.deepEqual([...resolutions.keys()], ["claim-1", "claim-2"]);
  assert.deepEqual(failures, []);
});

test("keeps the other posts when one post fails, but leaves its claim open", () => {
  const units = buildRepairUnits(targets, assets, visuals);
  const { appliedRepairs, resolutions, failures } = combinePostRepairs(targets, [
    { unit: units[0], repair: repair(["claim-9"], [removed("claim-1")]) },
    { unit: units[1], error: "output was cut off" },
    { unit: units[2], repair: repair(["claim-2"], [replaced("claim-2")], ["visual-2"]) }
  ], SOURCES, assets);
  assert.deepEqual([...appliedRepairs.keys()], ["asset-1", "asset-3"]);
  assert.deepEqual([...resolutions.keys()], ["claim-2"], "claim-1 still appears in asset-2");
  assert.deepEqual(failures, ["asset-2: output was cut off"]);
});

test("rejects inconsistent or unsupported post repairs", () => {
  const units = buildRepairUnits(targets, assets, visuals);
  const { appliedRepairs, failures } = combinePostRepairs(targets, [
    { unit: units[0], repair: repair(["claim-1", "claim-9"], [removed("claim-1")]) },
    { unit: units[1], repair: repair(["claim-1"], [replaced("claim-1", "src-invented")]) },
    { unit: units[2], repair: repair(["claim-2"], [replaced("claim-2")]) }
  ], SOURCES, assets);
  assert.equal(appliedRepairs.size, 0);
  assert.deepEqual(failures, [
    "asset-1: kept claim-1 after removing it",
    "asset-2: cited an unknown source for claim-1",
    "asset-3: did not rewrite every visual stating claim-2"
  ]);
});

test("a claim that one post drops and another replaces is recorded as replaced", () => {
  const units = buildRepairUnits(targets, assets, visuals);
  const { appliedRepairs, resolutions, failures } = combinePostRepairs([targets[0]], [
    { unit: units[0], repair: repair(["claim-9"], [removed("claim-1")]) },
    { unit: units[1], repair: repair(["claim-1"], [replaced("claim-1")]) }
  ], SOURCES, assets);
  assert.deepEqual([...appliedRepairs.keys()], ["asset-1", "asset-2"]);
  assert.deepEqual(resolutions.get("claim-1"), replaced("claim-1"));
  assert.deepEqual(failures, []);
});

// In a rehearsal, a figure was corrected in one post and published in another that said the same.
test("every post that says a claim in the same words is linked to it", () => {
  const total = claim("claim-1", "asset-1", "The running total is $4.5M.");
  const posts = [
    post("asset-1", ["claim-1", "claim-9"], { threadPosts: ["Add $1.5M in RWA perps. The running total is $4.5M."] }),
    post("asset-2", ["claim-9"], { threadPosts: ["Add $1.5M in RWA perps: the  RUNNING total is $4.5M!"] }),
    post("asset-3", [], { title: "The running total is $4.5M" }),
    post("asset-4", [], { copy: "The running total is $5M." }),
    post("asset-5", [], { copy: "The running total is $4.5MM." })
  ];
  const linked = linkPostsSaying([total], posts);
  assert.deepEqual(linked.map((item) => item.linkedClaims), [["claim-1", "claim-9"], ["claim-9", "claim-1"], ["claim-1"], [], []]);
  assert.deepEqual(buildRepairUnits([total], linked, []).map((unit) => unit.assetId), ["asset-1", "asset-2", "asset-3"]);
  // A very short claim would match posts that don't make it.
  assert.deepEqual(linkPostsSaying([claim("claim-2", "", "Free.")], [post("asset-1", [], { copy: "Feel free. Really." })])[0].linkedClaims, []);
});

test("a claim stays open while any post still says it", () => {
  const total = claim("claim-1", "asset-1", "The running total is $4.5M.");
  const posts = [post("asset-1", ["claim-1"], { copy: "The running total is $4.5M." }), post("asset-2", ["claim-2"])];
  const units = buildRepairUnits([total], posts, []);
  const run = (text, outcomes = []) => combinePostRepairs([total], [{ unit: units[0], repair: repair([], [removed("claim-1")], [], text) }, ...outcomes], SOURCES, posts);

  const gone = run({ copy: "The combined total is $5M." });
  assert.deepEqual([[...gone.resolutions.keys()], gone.failures], [["claim-1"], []]);

  // The rewrite is kept for what else it fixed, but the claim isn't counted as removed.
  const kept = run({ copy: "Add it up: the running total is $4.5M." });
  assert.deepEqual([[...kept.appliedRepairs.keys()], kept.resolutions.size, kept.failures], [["asset-1"], 0, ["claim-1: still said in asset-1"]]);
  assert.deepEqual(run({ title: "The running total is $4.5M" }).failures, ["claim-1: still said in asset-1"]);
  // An empty rewrite keeps the old text, so the old text is what counts.
  assert.deepEqual(run({ copy: " " }).failures, ["claim-1: still said in asset-1"]);

  // Another post's rewrite, for another claim, can bring it back.
  const other = { unit: { assetId: "asset-2", claimIds: [], visualIds: [] }, repair: repair(["claim-2"], [], [], { copy: "The running total is $4.5M." }) };
  assert.deepEqual(run({ copy: "The combined total is $5M." }, [other]).failures, ["claim-1: still said in asset-2"]);
});

test("the old words may stay inside a replacement that adds to them, and nowhere else", () => {
  const fee = claim("claim-1", "asset-1", "Trading costs nothing.");
  const posts = [post("asset-1", ["claim-1"], { copy: "Trading costs nothing." })];
  const [unit] = buildRepairUnits([fee], posts, []);
  const run = (replacementText, text) => combinePostRepairs([fee], [{ unit, repair: repair(["claim-1"], [{ ...replaced("claim-1"), replacementText }], [], text) }], SOURCES, posts).failures;
  const qualified = "For makers, trading costs nothing.";
  assert.deepEqual(run(qualified, { copy: "Good news. For makers, trading costs nothing." }), []);
  assert.deepEqual(run(qualified, { copy: "Good news. For makers, trading costs nothing.", title: "Trading costs nothing" }), ["claim-1: still said in asset-1"]);
  // A replacement that only shortens the claim doesn't excuse the full claim.
  assert.deepEqual(run("Trading costs", { copy: "Trading costs nothing." }), ["claim-1: still said in asset-1"]);
});

test("rejects a replacement whose quote is not in its cited source", () => {
  const units = buildRepairUnits(targets, assets, visuals);
  const { appliedRepairs, failures } = combinePostRepairs([targets[0]], [
    { unit: units[0], repair: repair(["claim-1", "claim-9"], [replaced("claim-1", "src-docs", "The Tree Runner costs $89 in the US")]) },
    { unit: units[1], repair: repair(["claim-1"], [replaced("claim-1", "src-docs", null)]) }
  ], SOURCES, assets);
  assert.equal(appliedRepairs.size, 0);
  assert.deepEqual(failures, [
    "asset-1: quoted a passage its source does not contain for claim-1",
    "asset-2: quoted a passage its source does not contain for claim-1"
  ]);
});

test("ClaimRepairError carries every failure and names the first three", () => {
  const error = new ClaimRepairError(["a", "b", "c", "d"]);
  assert.ok(error instanceof Error);
  assert.deepEqual(error.failures, ["a", "b", "c", "d"]);
  assert.equal(error.message, "no post could be repaired (a; b; c)");
});
