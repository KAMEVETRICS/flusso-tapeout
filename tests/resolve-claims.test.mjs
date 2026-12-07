/* global structuredClone */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
import { APIConnectionError } from "openai";
import { ClaimRepairError } from "../lib/claim-repair.ts";
import { assetText } from "../lib/editorial-policy.ts";
import { CLAIM_LIST_INSTRUCTIONS, ModelContentProvider } from "../lib/provider.ts";
import { says } from "../lib/text-match.ts";
import { CHANGING_DETAIL } from "../lib/time-sensitive.ts";

const { pack: ALLBIRDS } = JSON.parse(readFileSync(new URL("../output_examples/campaigns/allbirds-nightshift.json", import.meta.url), "utf8"));
const PRODUCT_PAGE = ALLBIRDS.sources.find((source) => source.id === "src-site-page-5");
// A plain passage of the product page, long enough for the quote check.
const QUOTE = PRODUCT_PAGE.extractedText.match(/[A-Za-z][A-Za-z0-9 ,'-]{40,120}[a-z]/)[0];

// Answers every structured completion with answer(input), and records the requests.
function fakeClient(answer) {
  const requests = [];
  const client = {
    baseURL: "http://fake.local/v1",
    chat: { completions: { parse: async (body) => {
      requests.push(body);
      const parsed = answer(JSON.parse(body.messages.at(-1).content));
      return { model: "fake-model", usage: { prompt_tokens: 1, completion_tokens: 1 }, choices: [{ message: { parsed, refusal: null } }] };
    } } }
  };
  return { client, requests };
}
const providerWith = (client) => new ModelContentProvider({ id: "openrouter", label: "fake", client, model: "fake-model", agentModel: "fake-model" });

// One post's repair: the body as it was, the given linked claims and resolutions.
function postRepair(input, linkedClaims, claimResolutions) {
  const post = input.post;
  return {
    assetUpdate: { title: post.title, copy: post.copy, threadPosts: post.threadPosts, article: post.article, slides: post.slides, videoScript: post.videoScript, linkedClaims },
    visualBriefUpdates: [],
    claimResolutions
  };
}
const replacement = { claimId: "claim-4", action: "replaced-with-supported", note: "Backed by the product page.", replacementText: "The Men's Cruiser is on the Allbirds site.", sourceId: PRODUCT_PAGE.id, evidenceQuote: QUOTE, confidence: 80 };

test("prefer-replace backs a claim with a quote the code verified", async () => {
  const pack = structuredClone(ALLBIRDS);
  pack.proofReport.claims.find((claim) => claim.id === "claim-4").secondOpinion = { agrees: false, reason: "not backed", model: "m" };
  const { client, requests } = fakeClient((input) => postRepair(input, ["claim-4", "claim-5"], [replacement]));
  const result = await providerWith(client).resolveClaims(pack, { claimIds: ["claim-4"], mode: "prefer-replace" });
  assert.equal(requests.length, 1, "one post carries claim-4");
  assert.match(requests[0].messages[0].content, /Prefer replaced-with-supported/);
  assert.match(requests[0].messages[0].content, /evidenceQuote/);
  // A test campaign got one replacement sentence in 6 posts, and a call to action twice in one post.
  assert.match(requests[0].messages[0].content, /Word the replacement to fit this post/);
  assert.match(requests[0].messages[0].content, /never add the CTA to the body/);
  const repaired = result.proofReport.claims.find((claim) => claim.id === "claim-4");
  assert.equal(repaired.status, "supported");
  assert.equal(repaired.repairAction, "replaced-with-supported");
  assert.equal(repaired.text, replacement.replacementText);
  assert.equal(repaired.evidence.length, 1);
  assert.equal(repaired.evidence[0].quote, QUOTE);
  assert.equal(repaired.evidence[0].sourceId, PRODUCT_PAGE.id);
  assert.match(repaired.evidence[0].sectionId, /^src-site-page-5#/);
  assert.equal(repaired.secondOpinion, undefined, "the new wording is checked again");
  assert.equal(result.proofReport.claims.find((claim) => claim.id === "claim-5").resolutionStatus, "unresolved", "claim-5 was not asked for");
});

test("a replacement whose quote is not in its source is not applied", async () => {
  const { client } = fakeClient((input) => postRepair(input, ["claim-4", "claim-5"], [{ ...replacement, evidenceQuote: "Allbirds shoes are certified carbon negative by every regulator." }]));
  await assert.rejects(providerWith(client).resolveClaims(ALLBIRDS, { claimIds: ["claim-4"], mode: "prefer-replace" }), ClaimRepairError);
});

test("remove mode asks for removal and records any other action as removed", async () => {
  const { client, requests } = fakeClient((input) => postRepair(input, ["claim-5"], [replacement]));
  const result = await providerWith(client).resolveClaims(ALLBIRDS, { claimIds: ["claim-4"], mode: "remove" });
  assert.match(requests[0].messages[0].content, /Use action removed for every claim/);
  const removed = result.proofReport.claims.find((claim) => claim.id === "claim-4");
  const original = ALLBIRDS.proofReport.claims.find((claim) => claim.id === "claim-4");
  assert.deepEqual([removed.resolutionStatus, removed.repairAction, removed.text], ["repaired", "removed", original.text]);
  assert.deepEqual(result.assets.find((asset) => asset.id === "asset-3").linkedClaims, ["claim-5"]);
});

test("in remove mode a post that keeps the claim is rejected", async () => {
  const { client } = fakeClient((input) => postRepair(input, ["claim-4", "claim-5"], [replacement]));
  await assert.rejects(providerWith(client).resolveClaims(ALLBIRDS, { claimIds: ["claim-4"], mode: "remove" }), (error) => error instanceof ClaimRepairError && /kept claim-4 after removing it/.test(error.message));
});

// A time-sensitive claim already has its source. In a test campaign, REPAIR only reworded them ("at
// least $10" stayed), yet they counted as supported, so the publisher's limit meant nothing.
function withTimeSensitive() {
  const pack = structuredClone(ALLBIRDS);
  pack.proofReport.claims.find((item) => item.id === "claim-4").status = "time-sensitive";
  return pack;
}

test("a time-sensitive claim is taken out, even when replacing is preferred", async () => {
  const { client, requests } = fakeClient((input) => postRepair(input, ["claim-5"], [replacement]));
  const result = await providerWith(client).resolveClaims(withTimeSensitive(), { claimIds: ["claim-4"], mode: "prefer-replace" });
  assert.match(requests[0].messages[0].content, /Use action removed for every claim/);
  assert.doesNotMatch(requests[0].messages[0].content, /Prefer replaced-with-supported/);
  assert.ok(requests[0].messages[0].content.includes(CHANGING_DETAIL), "the same definition the other models get");
  const claim = result.proofReport.claims.find((item) => item.id === "claim-4");
  assert.deepEqual([claim.status, claim.resolutionStatus, claim.repairAction, claim.replacedTexts], ["time-sensitive", "repaired", "removed", undefined]);

  // Keeping it in other words is not a repair.
  const { client: rewording } = fakeClient((input) => postRepair(input, ["claim-4", "claim-5"], [replacement]));
  await assert.rejects(
    providerWith(rewording).resolveClaims(withTimeSensitive(), { claimIds: ["claim-4"], mode: "prefer-replace" }),
    (error) => error instanceof ClaimRepairError && /kept claim-4 after removing it/.test(error.message)
  );
});

test("the first model, which lists the claims, gets the same definition of time-sensitive", () => {
  assert.ok(CLAIM_LIST_INSTRUCTIONS.includes(CHANGING_DETAIL));
});

test("in one post, a time-sensitive claim is taken out while an unsupported one is replaced", async () => {
  const { client, requests } = fakeClient((input) => {
    const repair = postRepair(input, ["claim-5"], [replacement, { ...replacement, claimId: "claim-5" }]);
    repair.assetUpdate.threadPosts = ["Find it on the Allbirds site."];
    return repair;
  });
  const result = await providerWith(client).resolveClaims(withTimeSensitive(), { claimIds: ["claim-4", "claim-5"], mode: "prefer-replace" });
  const instructions = requests[0].messages[0].content;
  assert.match(instructions, /Use action removed for claim-4\./);
  assert.match(instructions, /For the other claims, prefer replaced-with-supported/);
  const action = (id) => result.proofReport.claims.find((item) => item.id === id).repairAction;
  assert.deepEqual([action("claim-4"), action("claim-5")], ["removed", "replaced-with-supported"]);
});

// As in the rehearsal: two posts say the same sentence, and only the first is linked to the claim.
const TOTAL = "The running total is $4.5M.";
const TOTAL_ID = "claim-missed-1";
function twoPostsSaying() {
  const pack = structuredClone(ALLBIRDS);
  pack.proofReport.claims.push({ ...pack.proofReport.claims.find((item) => item.id === "claim-4"), id: TOTAL_ID, text: TOTAL, contentUsedIn: "asset-1" });
  const [first, last] = [pack.assets[0], pack.assets.at(-1)];
  first.threadPosts = ["Add $1.5M. " + TOTAL, ...first.threadPosts];
  first.linkedClaims = [...first.linkedClaims, TOTAL_ID];
  last.copy = "Add $1.5M: the running total is $4.5M. " + last.copy;
  return { pack, first: first.id, last: last.id };
}
const without = (text) => text.replace(/the running total is \$4\.5M\.?/gi, "see the docs.");
const dropped = { claimId: TOTAL_ID, action: "removed", note: "Removed.", replacementText: null, sourceId: null, evidenceQuote: null, confidence: null };

test("every post that says a claim is repaired with it, and the claim keeps its old words", async () => {
  const { pack, first, last } = twoPostsSaying();
  const seen = [];
  const { client } = fakeClient((input) => {
    seen.push([input.post.id, input.targetClaims.map((item) => item.id), input.post.linkedClaims.includes(TOTAL_ID)]);
    const links = input.post.linkedClaims.filter((id) => id !== TOTAL_ID);
    // The first post replaces the claim, and the second drops it.
    const repair = input.post.id === first
      ? postRepair(input, [...links, TOTAL_ID], [{ ...replacement, claimId: TOTAL_ID }])
      : postRepair(input, links, [dropped]);
    repair.assetUpdate.threadPosts = repair.assetUpdate.threadPosts.map(without);
    repair.assetUpdate.copy = without(repair.assetUpdate.copy);
    return repair;
  });
  const result = await providerWith(client).resolveClaims(pack, { claimIds: [TOTAL_ID], mode: "prefer-replace" });
  assert.deepEqual(seen.sort(), [[first, [TOTAL_ID], true], [last, [TOTAL_ID], true]]);
  assert.deepEqual(result.assets.filter((item) => says(assetText(item), TOTAL)), []);
  assert.deepEqual(result.assets.filter((item) => item.linkedClaims.includes(TOTAL_ID)).map((item) => item.id), [first]);
  const claim = result.proofReport.claims.find((item) => item.id === TOTAL_ID);
  assert.deepEqual([claim.repairAction, claim.text, claim.replacedTexts], ["replaced-with-supported", replacement.replacementText, [TOTAL]]);

  // Replaced again, it keeps both earlier wordings.
  claim.resolutionStatus = "unresolved";
  const { client: next } = fakeClient((input) => postRepair(input, input.post.linkedClaims, [{ ...replacement, claimId: TOTAL_ID, replacementText: "The site lists a Men's Cruiser." }]));
  const again = await providerWith(next).resolveClaims(result, { claimIds: [TOTAL_ID], mode: "prefer-replace" });
  assert.deepEqual(again.proofReport.claims.find((item) => item.id === TOTAL_ID).replacedTexts, [TOTAL, replacement.replacementText]);
});

test("a claim that a post still says stays open, whatever the model says it did", async () => {
  const { pack, first, last } = twoPostsSaying();
  // Every post comes back unchanged, with the claim reported as removed.
  const unchanged = (input) => postRepair(input, input.post.linkedClaims.filter((id) => id !== TOTAL_ID), [dropped]);
  await assert.rejects(
    providerWith(fakeClient(unchanged).client).resolveClaims(pack, { claimIds: [TOTAL_ID], mode: "remove" }),
    (error) => error instanceof ClaimRepairError && error.failures.includes(TOTAL_ID + ": still said in " + first + ", " + last)
  );
});

test("a claim made in a title can be taken out of it", async () => {
  const { pack, last } = twoPostsSaying();
  const post = pack.assets.at(-1);
  pack.assets = [{ ...post, copy: without(post.copy), title: "The running total is $4.5M", linkedClaims: [] }];
  const { client, requests } = fakeClient((input) => {
    const repair = postRepair(input, [], [dropped]);
    repair.assetUpdate.title = "How the total adds up";
    return repair;
  });
  const result = await providerWith(client).resolveClaims(pack, { claimIds: [TOTAL_ID], mode: "remove" });
  assert.match(requests[0].messages[0].content, /title, copy, threadPosts/);
  assert.deepEqual(result.assets.map((item) => [item.id, item.title]), [[last, "How the total adds up"]]);
  assert.equal(result.proofReport.claims.find((item) => item.id === TOTAL_ID).repairAction, "removed");

  // An empty title keeps the old one, so the claim is still there.
  const { client: blank } = fakeClient((input) => {
    const repair = postRepair(input, [], [dropped]);
    repair.assetUpdate.title = " ";
    return repair;
  });
  await assert.rejects(
    providerWith(blank).resolveClaims(pack, { claimIds: [TOTAL_ID], mode: "remove" }),
    (error) => error instanceof ClaimRepairError && error.failures.includes(TOTAL_ID + ": still said in " + last)
  );
});

test("a post that couldn't be rewritten stays linked to the claim it says", async () => {
  const { pack, first, last } = twoPostsSaying();
  const { client } = fakeClient((input) => {
    if (input.post.id === last) throw new Error("output was cut off");
    const repair = postRepair(input, input.post.linkedClaims.filter((id) => id !== TOTAL_ID && id !== "claim-4"), [{ ...dropped, claimId: input.targetClaims[0].id }]);
    repair.assetUpdate.threadPosts = repair.assetUpdate.threadPosts.map(without);
    return repair;
  });
  const result = await providerWith(client).resolveClaims(pack, { claimIds: [TOTAL_ID, "claim-4"], mode: "remove" });
  const status = (id) => result.proofReport.claims.find((item) => item.id === id).resolutionStatus;
  assert.deepEqual([status("claim-4"), status(TOTAL_ID)], ["repaired", "unresolved"]);
  assert.equal(says(assetText(result.assets.find((item) => item.id === first)), TOTAL), false, "the other post's rewrite is kept");
  assert.deepEqual(result.assets.filter((item) => item.linkedClaims.includes(TOTAL_ID)).map((item) => item.id), [last]);
});

test("a claim that no post is linked to or says is removed without a rewrite", async () => {
  const { pack } = twoPostsSaying();
  pack.assets = pack.assets.map((item) => ({ ...item, copy: without(item.copy), threadPosts: item.threadPosts.map(without), linkedClaims: item.linkedClaims.filter((id) => id !== TOTAL_ID) }));
  const { client, requests } = fakeClient(() => { throw new Error("no model call expected"); });
  const result = await providerWith(client).resolveClaims(pack, { claimIds: [TOTAL_ID], mode: "prefer-replace" });
  assert.equal(requests.length, 0);
  const claim = result.proofReport.claims.find((item) => item.id === TOTAL_ID);
  assert.deepEqual([claim.repairAction, claim.repairNote], ["removed", "No post is linked to this claim or says it in the same words."]);
});

test("a model that cannot be reached for any post is reported as the provider's error", async () => {
  const client = { baseURL: "http://fake.local/v1", chat: { completions: { parse: async () => { throw new APIConnectionError({ message: "socket hang up" }); } } } };
  await assert.rejects(providerWith(client).resolveClaims(ALLBIRDS, { claimIds: ["claim-4", "claim-7"], mode: "prefer-replace" }), APIConnectionError);
});

test("repairUnsupportedClaims repairs every open unsupported or conflicting claim, preferring replacements", async () => {
  const provider = providerWith(fakeClient(() => { throw new Error("no model call expected"); }).client);
  let seen = null;
  provider.resolveClaims = async (pack, options) => { seen = options; return pack; };
  await provider.repairUnsupportedClaims(ALLBIRDS);
  assert.deepEqual(seen, { claimIds: ["claim-4", "claim-5", "claim-7"], mode: "prefer-replace" });
});

// The quality baseline: fee figures taken out as time-sensitive left posts like "Check current
// conditions: <link>" (39 words down to 11).
test("taking a claim out keeps the post's point", async () => {
  const { client, requests } = fakeClient((input) => postRepair(input, ["claim-5"], [replacement]));
  await providerWith(client).resolveClaims(withTimeSensitive(), { claimIds: ["claim-4"], mode: "prefer-replace" });
  const instructions = requests[0].messages[0].content;
  assert.match(instructions, /Taking a claim out removes that assertion only/);
  assert.match(instructions, /never in place of it/);
});

// The quality baseline: two claims given the same replacement (Pacifica), and a replacement that
// says what a claim already in the posts says (Variational). One claim stands for each statement.
test("a replacement that says what another supported claim says is folded into that claim", async () => {
  const claimById = (result, id) => result.proofReport.claims.find((claim) => claim.id === id);
  const links = (result) => result.assets.find((asset) => asset.id === "asset-3").linkedClaims;

  const { client: twice } = fakeClient((input) => {
    const repair = postRepair(input, ["claim-4", "claim-5"], [replacement, { ...replacement, claimId: "claim-5" }]);
    repair.assetUpdate.threadPosts = ["Find it on the Allbirds site."];
    return repair;
  });
  const both = await providerWith(twice).resolveClaims(ALLBIRDS, { claimIds: ["claim-4", "claim-5"], mode: "prefer-replace" });
  assert.deepEqual([claimById(both, "claim-4").repairAction, claimById(both, "claim-4").status], ["replaced-with-supported", "supported"]);
  const folded = claimById(both, "claim-5");
  assert.deepEqual([folded.resolutionStatus, folded.repairAction], ["repaired", "removed"]);
  assert.match(folded.repairNote, /says what claim-4 says/);
  assert.deepEqual(links(both), ["claim-4"]);

  const first = ALLBIRDS.proofReport.claims.find((claim) => claim.id === "claim-1");
  const { client: existing } = fakeClient((input) => postRepair(input, ["claim-4", "claim-5"], [{ ...replacement, replacementText: first.text }]));
  const merged = await providerWith(existing).resolveClaims(ALLBIRDS, { claimIds: ["claim-4"], mode: "prefer-replace" });
  assert.equal(claimById(merged, "claim-4").repairAction, "removed");
  assert.match(claimById(merged, "claim-4").repairNote, /says what claim-1 says/);
  assert.deepEqual(links(merged), ["claim-1", "claim-5"]);
  assert.deepEqual([claimById(merged, "claim-1").contentUsedIn, claimById(merged, "claim-1").status], [first.contentUsedIn + ", asset-3", "supported"]);

  // claim-6 comes later, but it was not replaced now: claim-4 is folded into it.
  const later = ALLBIRDS.proofReport.claims.find((claim) => claim.id === "claim-6");
  const { client: before } = fakeClient((input) => postRepair(input, ["claim-4", "claim-5"], [{ ...replacement, replacementText: later.text }]));
  const intoLater = await providerWith(before).resolveClaims(ALLBIRDS, { claimIds: ["claim-4"], mode: "prefer-replace" });
  assert.match(claimById(intoLater, "claim-4").repairNote, /says what claim-6 says/);
  assert.deepEqual(links(intoLater), ["claim-6", "claim-5"]);

  // claim-5 is unsupported: the verified replacement is not folded into it.
  const open = ALLBIRDS.proofReport.claims.find((claim) => claim.id === "claim-5");
  const { client: unsupported } = fakeClient((input) => postRepair(input, ["claim-4", "claim-5"], [{ ...replacement, replacementText: open.text }]));
  const kept = await providerWith(unsupported).resolveClaims(ALLBIRDS, { claimIds: ["claim-4"], mode: "prefer-replace" });
  assert.equal(claimById(kept, "claim-4").repairAction, "replaced-with-supported");
  assert.deepEqual(links(kept), ["claim-4", "claim-5"]);
});
