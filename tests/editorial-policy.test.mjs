import assert from "node:assert/strict";
import test from "node:test";
import {
  findInternalNotes,
  blockingIssues,
  findRepeatedHooks,
  hookSimilarity,
  inspectEditorialAssets,
  matchAssetsToDrafts,
  threadOverlongXPost
} from "../lib/editorial-policy.ts";

const brief = {
  platforms: ["Medium"]
};

function articleAsset(wordsPerSection) {
  const body = Array.from({ length: wordsPerSection }, (_, index) => `word${index}`).join(" ");
  return {
    id: "asset-1",
    type: "article",
    platform: "Medium",
    title: "A specific technical article",
    copy: "A concise summary.",
    cta: "Review the implementation.",
    linkedClaims: [],
    calendarItemId: "cal-1",
    seriesId: "series-1",
    segment: "builders",
    territory: "infrastructure",
    hookId: "hook-1",
    editorialMode: "technical-explainer",
    contentFormat: "article",
    threadPosts: [],
    slides: [],
    videoScript: null,
    article: {
      subtitle: "A practical architecture review",
      introduction: body,
      sections: [
        { heading: "Mechanism", body },
        { heading: "Tradeoffs", body },
        { heading: "Operations", body }
      ],
      conclusion: body,
      tags: ["architecture"]
    },
    visualBriefId: ""
  };
}

test("rejects structurally complete but shallow articles", () => {
  const issues = inspectEditorialAssets([articleAsset(20)], brief);
  assert.ok(issues.some((issue) => issue.code === "article-depth"));
});

test("accepts developed articles of at least 300 words", () => {
  const issues = inspectEditorialAssets([articleAsset(70)], brief);
  assert.equal(issues.some((issue) => issue.code === "article-depth"), false);
});

const drafts = [1, 2, 3, 4, 5].map((n) => ({ id: "asset-" + n, calendarItemId: "cal-" + n }));

test("keeps rewritten assets that return their exact draft IDs", () => {
  const result = matchAssetsToDrafts(drafts.map((draft) => ({ ...draft, title: "rewrite" })), drafts);
  assert.deepEqual(result.matched.map((asset) => asset.id), ["asset-1", "asset-2", "asset-3", "asset-4", "asset-5"]);
  assert.equal(result.renamed.size, 0);
  assert.deepEqual(result.missing, []);
});

test("restores renamed assets by calendar item and reports omitted drafts", () => {
  const result = matchAssetsToDrafts([
    { id: "asset-1", calendarItemId: "cal-1" },
    { id: "asset_02", calendarItemId: "cal-2" },
    { id: "asset-4", calendarItemId: "cal-4" },
    { id: "bonus", calendarItemId: "cal-9" },
    { id: "asset-4", calendarItemId: "cal-4" }
  ], drafts);

  assert.deepEqual(result.matched.map((asset) => asset.id).sort(), ["asset-1", "asset-2", "asset-4"]);
  assert.deepEqual([...result.renamed], [["asset_02", "asset-2"]]);
  assert.deepEqual(result.missing.map((draft) => draft.id), ["asset-3", "asset-5"]);
});

test("prefers exact IDs over calendar matches from other candidates", () => {
  const result = matchAssetsToDrafts([
    { id: "renamed", calendarItemId: "cal-1", title: "wrong" },
    { id: "asset-1", calendarItemId: "cal-1", title: "right" }
  ], drafts.slice(0, 1));
  assert.deepEqual(result.matched, [{ id: "asset-1", calendarItemId: "cal-1", title: "right" }]);
  assert.equal(result.renamed.size, 0);
});

// Seen in test campaigns: posts that told readers what the writer's sources didn't say.
test("flags remarks about the supplied sources and the writer's own caution", () => {
  assert.deepEqual(findInternalNotes("Its supplied description doesn't show a specific research workflow, so keep the claim to what's stated."), ["a remark about the supplied sources", "a note about the claims"]);
  assert.deepEqual(findInternalNotes("The provided information does not confirm EU access or timing."), ["a remark about the supplied sources"]);
  assert.deepEqual(findInternalNotes("Pacifica describes Neptune as an AI trading workspace. Pacifica provided liquidity to 44% of Solana perps volume."), []);
});

test("flags internal notes that leak into client copy", () => {
  assert.deepEqual(findInternalNotes("Doma bridges DNS and onchain trading."), []);
  assert.deepEqual(
    findInternalNotes("This positioning is a working assumption and should be validated with the brand team."),
    ["an internal caveat"]
  );
  assert.deepEqual(findInternalNotes("Read more at [insert link]. TODO add stat"), ["a placeholder marker", "a bracketed placeholder"]);
  assert.deepEqual(findInternalNotes("Backed by claim-3 and src-brand-site"), ["an internal ID"]);
});

test("reports leaked notes as editorial issues", () => {
  const leaky = { ...articleAsset(70), copy: "Note: TBD after the brand confirms pricing." };
  const issues = inspectEditorialAssets([leaky], brief);
  assert.ok(issues.some((issue) => issue.code === "internal-note"));
});

test("finds repeated hooks and spares items that must keep their wording", () => {
  const items = [
    { id: "cal-1", hook: "Found a domain on Doma. Now what: inspect it, swap it, launch it, or keep it." },
    { id: "cal-2", hook: "Registrars still matter in an onchain domain workflow." },
    { id: "cal-7", hook: "Found a domain on Doma. Now what: inspect it, swap it, launch it, or keep it in your portfolio." }
  ];
  assert.ok(hookSimilarity(items[0].hook, items[2].hook) > 0.6);
  assert.deepEqual(findRepeatedHooks(items), ["cal-7"]);
  assert.deepEqual(findRepeatedHooks(items, new Set(["cal-7"])), ["cal-1"]);
  assert.deepEqual(findRepeatedHooks(items, new Set(["cal-1", "cal-7"])), []);
});

function socialAsset(overrides) {
  return {
    ...articleAsset(70),
    article: null,
    copy: "Your sneakers can do more. Here is how the new runner is built.",
    visualBriefId: "visual-1",
    ...overrides
  };
}

const beat = { visual: "Close-up of the sole", voiceover: "This foam is made from sugarcane.", onScreenText: "Sugarcane foam" };

// A test campaign said "Neptune is Pacifica's AI trading workspace" in 9 of its 22 posts.
test("flags a sentence used in more than two posts", () => {
  const line = "Neptune is Pacifica's AI trading workspace: https://app.pacifica.fi/agent";
  const post = (n, copy) => socialAsset({ id: "asset-" + n, platform: "X", contentFormat: "short-post", copy });
  const repeated = (assets) => inspectEditorialAssets(assets, { platforms: ["X"] }).filter((issue) => issue.code === "repeated-sentence");
  const shouted = line.toUpperCase().replace("HTTPS://APP.PACIFICA.FI/AGENT", "https://app.pacifica.fi/agent").replace("'", "’");
  const flagged = repeated([1, 2, 3, 4].map((n) => post(n, "Opening " + n + " is its own. " + (n % 2 ? line : shouted))));
  assert.deepEqual(flagged.map((issue) => issue.assetId), ["asset-3", "asset-4"]);
  assert.match(flagged[0].message, /asset-1 and asset-2/);
  assert.deepEqual(repeated([1, 2].map((n) => post(n, "Opening " + n + " is its own. " + line))), [], "two posts may share a line");
  assert.deepEqual(repeated([1, 2, 3].map((n) => post(n, "Opening " + n + " is its own. Explore Neptune now."))), [], "short calls to action may repeat");
});

// A left-over style issue must not fail a paid campaign; it gets one repair, then it is logged.
test("style issues are repaired once, but don't fail the campaign afterwards", () => {
  const line = "Neptune is Pacifica's AI trading workspace for traders.";
  const post = (n, copy) => socialAsset({ id: "asset-" + n, platform: "X", contentFormat: "short-post", copy });
  const issues = inspectEditorialAssets([
    post(1, "One. " + line), post(2, "Two. " + line), post(3, "Three. " + line),
    post(4, "The supplied description doesn't say more."), post(5, "Backed by claim-3.")
  ], { platforms: ["X"] });
  const codes = (list) => list.map((issue) => issue.assetId + " " + issue.code).filter((code) => !code.includes("format-mix") && !code.includes("duplicate-opening"));
  assert.deepEqual(codes(blockingIssues(issues, false)), ["asset-4 internal-note", "asset-5 internal-note", "asset-3 repeated-sentence"]);
  assert.deepEqual(codes(blockingIssues(issues, true)), ["asset-5 internal-note"], "an internal ID still blocks");
});

test("accepts complete Instagram carousels and TikTok scripts", () => {
  const issues = inspectEditorialAssets([
    socialAsset({ id: "asset-1", platform: "Instagram", contentFormat: "carousel", slides: [1, 2, 3].map((n) => ({ headline: "Slide " + n, body: "Point " + n })) }),
    socialAsset({ id: "asset-2", platform: "TikTok", contentFormat: "short-video", visualBriefId: "visual-2", videoScript: { hook: "Guess what this sole is made of.", beats: [beat, beat, beat], durationSeconds: 30, audioNote: "Upbeat, no lyrics" } })
  ], { platforms: ["Instagram", "TikTok"] });
  assert.deepEqual(issues.filter((issue) => issue.code !== "duplicate-opening"), []);
});

test("flags wrong formats, thin carousels, incomplete scripts, long captions, and missing visuals", () => {
  const issues = inspectEditorialAssets([
    socialAsset({ id: "asset-1", platform: "Instagram", contentFormat: "short-post", copy: "x".repeat(2201), visualBriefId: "" }),
    socialAsset({ id: "asset-2", platform: "Instagram", contentFormat: "carousel", slides: [{ headline: "One", body: "" }], copy: "Second caption." }),
    socialAsset({ id: "asset-3", platform: "TikTok", contentFormat: "short-video", videoScript: { hook: "Hook", beats: [beat], durationSeconds: 30, audioNote: "" }, copy: "Third caption." }),
    socialAsset({ id: "asset-4", platform: "TikTok", contentFormat: "short-video", videoScript: { hook: "Hook", beats: [beat, beat, beat], durationSeconds: 200, audioNote: "" }, copy: "Fourth caption." })
  ], { platforms: ["Instagram", "TikTok"] });
  const codes = issues.filter((issue) => issue.code !== "duplicate-opening").map((issue) => issue.assetId + " " + issue.code);
  assert.deepEqual(codes, [
    "asset-1 instagram-format",
    "asset-1 caption-length",
    "asset-1 visual-required",
    "asset-2 carousel-structure",
    "asset-3 video-script",
    "asset-4 video-duration"
  ]);
});

test("turns an over-length X short post into a thread of the same words", () => {
  const sentence = "Linear keeps planning, triage, and review in one place so engineering managers see the whole cycle.";
  const copy = Array(4).fill(sentence).join(" ");
  const threaded = threadOverlongXPost({ platform: "X", contentFormat: "short-post", copy, threadPosts: [] });
  assert.equal(threaded.contentFormat, "thread");
  assert.ok(threaded.threadPosts.length >= 3 && threaded.threadPosts.every((post) => post.length <= 280));
  assert.equal(threaded.threadPosts.join(" "), copy);
  const short = { platform: "X", contentFormat: "short-post", copy: "Short.", threadPosts: [] };
  assert.equal(threadOverlongXPost(short), short);
});

// Two Variational quality runs of three failed outright (3 Dec 2026): a post still said "users" or
// "decentralized" after the editorial repair, and an avoided word was a hard issue. On a paid order
// that is a failed order and a refund. A word the voice guide avoids for style is repaired once and
// then left; one that promises an outcome or denies risk stays hard.
test("a style word the voice guide avoids is soft; a promise or a denial of risk stays hard", () => {
  const promises = ["risk-free", "guaranteed returns", "zero risk", "no risk", "riskless", "can't lose", "cannot lose", "sure thing", "assured"];
  const avoid = ["users", "seamless", ...promises];
  const post = { ...articleAsset(70), copy: "Seamless for users. " + promises.join(", ") + "." };
  const found = inspectEditorialAssets([post], brief, avoid).filter((issue) => issue.code === "voice-avoid-term");
  const word = (issue) => issue.message.match(/"([^"]+)"/)[1];
  assert.deepEqual(found.filter((issue) => issue.soft).map(word).sort(), ["seamless", "users"]);
  assert.deepEqual(found.filter((issue) => !issue.soft).map(word).sort(), [...promises].sort());
  assert.deepEqual(blockingIssues(found, true).map(word).sort(), [...promises].sort(), "only these stop a campaign after the repair");
  assert.equal(blockingIssues(found, false).length, avoid.length, "every one goes to the repair");
});
