/* global Response */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
import { archiveUrl, sectionHash } from "../lib/loop/archive.ts";
import { runCorrectnessChecks } from "../lib/loop/correctness.ts";
import { claimNumbersMatch } from "../lib/loop/number-check.ts";
import { secondModelProvider, textProvider } from "../lib/model-provider.ts";
import { numbersIn, wholeNumbers } from "../lib/numbers.ts";
import { summarizeProof } from "../lib/proof.ts";
import { ContentAssetSchema } from "../lib/schemas.ts";
import { CHANGING_DETAIL } from "../lib/time-sensitive.ts";

const disagree = JSON.parse(readFileSync(new URL("./fixtures/second-model/disagree.json", import.meta.url), "utf8"));

const SOURCE_TEXT = "## Materials\nOur runner uses sugarcane-based foam in the midsole. The Tree Runner costs $98 in the US.";
const asset = (id, copy) => ({ id, type: "post", platform: "x", title: "", copy, cta: "", linkedClaims: [], threadPosts: [], article: null, slides: [], videoScript: null });
function pack({ claims, assets = [asset("asset-1", "The Tree Runner costs $98. It is carbon neutral.")] }) {
  return {
    sources: [{ id: "src-1", title: "Allbirds", url: "https://www.allbirds.com/materials", sourceType: "website", extractedText: SOURCE_TEXT, fetchedAt: "2026-11-27T00:00:00.000Z", fetchStatus: "fetched", wordCount: 20, completeness: "full", authority: "first-party", contentHash: "" }],
    assets,
    proofReport: summarizeProof(claims),
    agentPlan: null
  };
}
function claim(id, text, quote, status = "supported") {
  return { id, text, contentUsedIn: "asset-1", claimKind: "product-fact", checkedAt: "", confidence: 80, status, resolutionStatus: "unresolved", repairAction: null, repairNote: "", repairedAt: null, recommendation: "", evidence: [{ sourceId: "src-1", sectionId: "", quote, locator: "", stance: "supports" }] };
}
function fakeGenerate({ opinions = disagree, missed = { missed: [] } } = {}) {
  const calls = [];
  const generate = async (request) => {
    calls.push(request.step);
    if (request.step === "second-opinion") return { output: opinions.output, model: opinions.model };
    if (request.step === "missed-claims") return { output: missed, model: "anthropic/claude-sonnet-5.5" };
    throw new Error("unexpected step " + request.step);
  };
  return { calls, generate };
}

// The evidence judge: for each statement listed, its verdict and the passage it quotes.
function fakeJudge(verdicts = {}) {
  const asked = [];
  const judge = async (_pack, claims, documents) => {
    asked.push({ texts: claims.map((item) => item.text), documents });
    return claims.map((item) => {
      const answer = verdicts[item.text];
      const document = documents.find((candidate) => candidate.claimId === item.id);
      return answer && document
        ? { claimId: item.id, verdict: answer.verdict ?? "supported", evidenceDocumentId: document.id, evidenceExcerpt: answer.quote, confidence: 90, note: "" }
        : { claimId: item.id, verdict: "not-found", evidenceDocumentId: null, evidenceExcerpt: null, confidence: 0, note: "" };
    });
  };
  return { asked, judge };
}
// A second model that agrees with every claim, and finds the given statements in the posts it reads:
// missed ones, and leftovers of what was taken out. It calls the claims listed in timely time-sensitive.
function agreeable(missed = [], leftovers = [], timely = []) {
  const requests = [];
  const generate = async (request) => {
    requests.push(request);
    if (request.step === "second-opinion") return { output: { opinions: request.input.claims.map((item) => ({ claimId: item.claimId, agrees: true, timeSensitive: timely.includes(item.claim), reason: "ok" })) }, model: "m" };
    const read = new Set(request.input.assets.map((item) => item.assetId));
    const found = request.step === "leftovers" ? leftovers : missed;
    return { output: { missed: found.filter((item) => read.has(item.assetId)) }, model: "m" };
  };
  return { generate, requests, sent: (step) => requests.filter((request) => request.step === step).map((request) => request.input) };
}
const FOAM = "Our runner uses sugarcane-based foam in the midsole.";
const FOAM_QUOTE = "uses sugarcane-based foam in the midsole";
const onePost = (copy) => pack({ claims: [], assets: [asset("asset-1", copy)] });
const archive = async () => null;

test('"grew 40%" backed by a quote saying 14% fails the number check', () => {
  assert.equal(claimNumbersMatch("Revenue grew 40% last year", "revenue grew 14% in 2025"), false);
});

test('"1,500" matches "1500"', () => {
  assert.equal(claimNumbersMatch("Over 1,500 teams use it", "used by 1500 teams"), true);
  assert.equal(claimNumbersMatch("Teams love it", "no numbers here"), true);
  assert.equal(claimNumbersMatch("Costs $98", "The Tree Runner costs $98 in the US."), true);
});

test("the moved number helpers behave as before", () => {
  assert.deepEqual(wholeNumbers("1,500 and 1500.0 and 500"), ["1500", "1500", "500"]);
  assert.deepEqual(numbersIn("per fact-48 the figure is 12"), ["12"]);
});

test("second-model disagreement marks the claim unsupported", async () => {
  const claims = [claim("claim-1", "The Tree Runner is carbon neutral.", "Our runner uses sugarcane-based foam in the midsole."), claim("claim-2", "The Tree Runner costs $98.", "The Tree Runner costs $98 in the US.")];
  const { generate } = fakeGenerate();
  const out = await runCorrectnessChecks(pack({ claims }), { generate, archive: async () => "https://web.archive.org/web/1/x" });
  const [c1, c2] = out.proofReport.claims;
  assert.equal(c1.status, "unsupported");
  assert.equal(c1.resolutionStatus, "unresolved");
  assert.match(c1.recommendation, /second model/i);
  assert.deepEqual(c1.secondOpinion, { agrees: false, reason: disagree.output.opinions[0].reason, model: disagree.model });
  assert.equal(c2.status, "supported");
  assert.equal(c2.secondOpinion.agrees, true);
  assert.equal(out.proofReport.unsupported, 1);
});

test("a number mismatch marks the claim unsupported without asking the second model about it", async () => {
  const claims = [claim("claim-9", "The Tree Runner costs $89.", "The Tree Runner costs $98 in the US.")];
  const { calls, generate } = fakeGenerate({ opinions: { model: "m", output: { opinions: [] } } });
  const out = await runCorrectnessChecks(pack({ claims }), { generate, archive: async () => null });
  assert.equal(out.proofReport.claims[0].status, "unsupported");
  assert.match(out.proofReport.claims[0].recommendation, /89/);
  assert.equal(calls.includes("second-opinion"), false);
  assert.equal(out.proofReport.claims[0].archive, undefined, "a failed claim is not archived");
});

test("a missed statement that no source backs becomes an unsupported claim, only once", async () => {
  const claims = [claim("claim-2", "The Tree Runner costs $98.", "The Tree Runner costs $98 in the US.")];
  const { generate } = fakeGenerate({ opinions: { model: "m", output: { opinions: [{ claimId: "claim-2", agrees: true, reason: "ok" }] } }, missed: { missed: [{ assetId: "asset-1", text: "It is carbon neutral." }, { assetId: "asset-1", text: "The Tree Runner costs $98." }] } });
  const { judge } = fakeJudge();
  const out = await runCorrectnessChecks(pack({ claims }), { generate, judge, archive });
  const added = out.proofReport.claims.filter((c) => c.origin === "missed-claim-check");
  assert.equal(added.length, 1, "a statement already in the claim list is not added again");
  assert.equal(added[0].text, "It is carbon neutral.");
  assert.equal(added[0].status, "unsupported");
  assert.match(added[0].recommendation, /missed-claim check found this statement/, "no web search ran, so it doesn't blame one");
  assert.equal(added[0].contentUsedIn, "asset-1");
  // Linked from its post like any governance claim, so REPAIR and STRIP can find it there.
  assert.deepEqual(out.assets[0].linkedClaims, [added[0].id]);
  // Finding it again after an edit to its post does not duplicate it.
  const edited = { ...out, assets: out.assets.map((item) => ({ ...item, copy: item.copy + " New." })) };
  const again = await runCorrectnessChecks(edited, { generate, judge, archive });
  assert.equal(again.proofReport.claims.filter((c) => c.origin === "missed-claim-check").length, 1);
  assert.deepEqual(again.assets[0].linkedClaims, [added[0].id]);
});

test("archive failure leaves snapshotUrl null and keeps the section hash", async () => {
  const claims = [claim("claim-2", "The Tree Runner costs $98.", "The Tree Runner costs $98 in the US.")];
  const { generate } = fakeGenerate({ opinions: { model: "m", output: { opinions: [{ claimId: "claim-2", agrees: true, reason: "ok" }] } } });
  const out = await runCorrectnessChecks(pack({ claims }), { generate, archive: async () => null });
  const archived = out.proofReport.claims[0].archive;
  assert.equal(archived.snapshotUrl, null);
  assert.match(archived.sectionHash, /^0x[0-9a-f]{64}$/);
  // The hash covers the section body that splitIntoSections yields (headings are not part of it).
  assert.equal(archived.sectionHash, sectionHash("Our runner uses sugarcane-based foam in the midsole. The Tree Runner costs $98 in the US."));
  assert.equal(sectionHash("Our  runner uses\nsugarcane-based foam"), sectionHash("our runner uses sugarcane-based foam"), "the hash is over normalised text");
});

test("a missed statement that does not appear in the asset is ignored", async () => {
  const claims = [claim("claim-2", "The Tree Runner costs $98.", "The Tree Runner costs $98 in the US.")];
  const { generate } = fakeGenerate({ opinions: { model: "m", output: { opinions: [{ claimId: "claim-2", agrees: true, reason: "ok" }] } }, missed: { missed: [{ assetId: "asset-1", text: "It ships free worldwide." }, { assetId: "asset-404", text: "It is carbon neutral." }] } });
  const out = await runCorrectnessChecks(pack({ claims }), { generate, archive: async () => null });
  assert.equal(out.proofReport.claims.length, 1);
});

test("the second model is asked again for a claim it gave no opinion on, then the claim fails", async () => {
  const claims = [claim("claim-2", "The Tree Runner costs $98.", "The Tree Runner costs $98 in the US.")];
  const { calls, generate } = fakeGenerate({ opinions: { model: "m", output: { opinions: [{ claimId: "claim-other", agrees: true, reason: "not asked" }] } } });
  const out = await runCorrectnessChecks(pack({ claims }), { generate, archive: async () => null });
  assert.equal(calls.filter((step) => step === "second-opinion").length, 2);
  assert.equal(out.proofReport.claims[0].status, "unsupported");
  assert.equal(out.proofReport.claims[0].secondOpinion.agrees, false);
});

test("a claim that already has a second opinion is not asked about again", async () => {
  const agreed = { ...claim("claim-2", "The Tree Runner costs $98.", "The Tree Runner costs $98 in the US."), secondOpinion: { agrees: true, reason: "ok", model: "m" } };
  const { calls, generate } = fakeGenerate();
  await runCorrectnessChecks(pack({ claims: [agreed] }), { generate, archive: async () => null });
  assert.equal(calls.includes("second-opinion"), false);
});

test("claims sharing a source URL archive it once", async () => {
  const claims = [claim("claim-2", "The Tree Runner costs $98.", "The Tree Runner costs $98 in the US."), claim("claim-3", "The runner uses sugarcane-based foam.", "Our runner uses sugarcane-based foam in the midsole.")];
  const { generate } = fakeGenerate({ opinions: { model: "m", output: { opinions: [{ claimId: "claim-2", agrees: true, reason: "ok" }, { claimId: "claim-3", agrees: true, reason: "ok" }] } } });
  const archived = [];
  const out = await runCorrectnessChecks(pack({ claims }), { generate, archive: async (url) => { archived.push(url); return "https://web.archive.org/web/20261127000000/" + url; } });
  assert.deepEqual(archived, ["https://www.allbirds.com/materials"]);
  assert.deepEqual(out.proofReport.claims.map((c) => c.archive.snapshotUrl), ["https://web.archive.org/web/20261127000000/https://www.allbirds.com/materials", "https://web.archive.org/web/20261127000000/https://www.allbirds.com/materials"]);
});

test("archiveUrl: anonymous 429 gives null, a thrown fetch gives null, keyed SPN2 gives the snapshot", async () => {
  const logged = [];
  const log = (message) => logged.push(message);
  assert.equal(await archiveUrl("https://example.com", async () => new Response("slow down", { status: 429 }), { env: {}, log }), null);
  assert.equal(await archiveUrl("https://example.com", async () => { throw new Error("offline"); }, { env: {}, log }), null);
  assert.equal(logged.length, 2, "each failure is logged");
  const anonymous = await archiveUrl("https://example.com", async () => new Response("", { status: 200, headers: { "Content-Location": "/web/20261127120000/https://example.com/" } }), { env: {}, log });
  assert.equal(anonymous, "https://web.archive.org/web/20261127120000/https://example.com/");
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([String(url), init?.headers?.Authorization ?? null]);
    if (String(url) === "https://web.archive.org/save") return Response.json({ job_id: "job-1" });
    return Response.json({ status: "success", timestamp: "20261127120000", original_url: "https://example.com/" });
  };
  const snapshot = await archiveUrl("https://example.com", fetchImpl, { env: { ARCHIVE_ACCESS_KEY: "a", ARCHIVE_SECRET_KEY: "s" }, sleep: async () => {} });
  assert.equal(snapshot, "https://web.archive.org/web/20261127120000/https://example.com/");
  assert.equal(seen[0][1], "LOW a:s");
});

test("secondModelProvider rejects the same provider as the main model", () => {
  assert.throws(() => secondModelProvider({ FLUSSO_TEXT_PROVIDER: "openrouter", OPENROUTER_MODEL: "openai/gpt-5.6-luna", SECOND_MODEL: "openai/gpt-4.1" }), /different provider/);
  assert.throws(() => secondModelProvider({ FLUSSO_TEXT_PROVIDER: "openrouter", OPENROUTER_MODEL: "openai/gpt-5.6-luna" }), /SECOND_MODEL/);
  const second = secondModelProvider({ FLUSSO_TEXT_PROVIDER: "openrouter", OPENROUTER_MODEL: "openai/gpt-5.6-luna", SECOND_MODEL: "anthropic/claude-sonnet-5.5", OPENROUTER_API_KEY: "or" });
  assert.deepEqual([second.id, second.model, second.agentModel], ["openrouter", "anthropic/claude-sonnet-5.5", "anthropic/claude-sonnet-5.5"]);
  // With Nightshift chosen, the main model is the Nightshift one (Nemotron by default).
  assert.throws(() => secondModelProvider({ FLUSSO_TEXT_PROVIDER: "meterless", METERLESS_RUNTIME_TOKEN: "rt-abc", SECOND_MODEL: "nvidia/llama-3.3-nemotron-super-49b-v1.5" }), /different provider/);
});

test("an unknown FLUSSO_TEXT_PROVIDER is refused", () => {
  assert.throws(() => textProvider({ FLUSSO_TEXT_PROVIDER: "nightshift", OPENROUTER_API_KEY: "or" }), /FLUSSO_TEXT_PROVIDER/);
});

test("FLUSSO_TEXT_PROVIDER=openrouter ignores a Nightshift token", () => {
  const provider = textProvider({ FLUSSO_TEXT_PROVIDER: "openrouter", METERLESS_RUNTIME_TOKEN: "rt-abc", OPENROUTER_API_KEY: "or" });
  assert.equal(provider.id, "openrouter");
  assert.equal(textProvider({ METERLESS_RUNTIME_TOKEN: "rt-abc", OPENROUTER_API_KEY: "or" }).id, "meterless", "auto still prefers a configured Nightshift");
});

// Spec 6.5: the statements the second model finds are "checked like any claim".
test("a missed statement that a captured source backs is supported, once the second model agrees", async () => {
  const { generate, sent } = agreeable([{ assetId: "asset-1", text: FOAM }]);
  const { asked, judge } = fakeJudge({ [FOAM]: { quote: FOAM_QUOTE } });
  const out = await runCorrectnessChecks(onePost(FOAM), { generate, judge, archive });
  const [added] = out.proofReport.claims;
  assert.equal(added.origin, "missed-claim-check");
  assert.equal(added.status, "supported");
  assert.deepEqual(added.evidence.map((entry) => [entry.sourceId, entry.quote, entry.stance]), [["src-1", FOAM_QUOTE, "supports"]]);
  assert.equal(added.secondOpinion.agrees, true);
  assert.deepEqual(sent("second-opinion").flatMap((input) => input.claims.map((item) => item.claimId)), [added.id]);
  assert.match(added.archive.sectionHash, /^0x[0-9a-f]{64}$/);
  assert.deepEqual(asked.map((call) => call.texts), [[FOAM]]);
  assert.ok(asked[0].documents.length > 0 && asked[0].documents.every((document) => document.sourceId === "src-1"), "only the campaign's own sources are read");
  assert.equal(out.proofReport.unsupported, 0);
});

test("a missed statement still has to pass the number check and the second model", async () => {
  const price = "The Tree Runner costs $89.";
  const wrongNumber = await runCorrectnessChecks(onePost(price), {
    generate: agreeable([{ assetId: "asset-1", text: price }]).generate,
    judge: fakeJudge({ [price]: { quote: "The Tree Runner costs $98 in the US." } }).judge,
    archive
  });
  assert.equal(wrongNumber.proofReport.claims[0].status, "unsupported");

  const disagreeing = async (request) => request.step === "second-opinion"
    ? { output: { opinions: request.input.claims.map((item) => ({ claimId: item.claimId, agrees: false, reason: "overstated" })) }, model: "m" }
    : { output: { missed: [{ assetId: "asset-1", text: FOAM }] }, model: "m" };
  const refused = await runCorrectnessChecks(onePost(FOAM), { generate: disagreeing, judge: fakeJudge({ [FOAM]: { quote: FOAM_QUOTE } }).judge, archive });
  assert.equal(refused.proofReport.claims[0].status, "unsupported");
});

test("a missed statement that a source contradicts is a conflict, and an invented quote backs nothing", async () => {
  const run = async (answer) => (await runCorrectnessChecks(onePost(FOAM), {
    generate: agreeable([{ assetId: "asset-1", text: FOAM }]).generate,
    judge: fakeJudge({ [FOAM]: answer }).judge,
    archive
  })).proofReport.claims[0];
  assert.equal((await run({ verdict: "contradicted", quote: FOAM_QUOTE })).status, "conflict");
  const invented = await run({ quote: "uses recycled rubber in the outsole" });
  assert.equal(invented.status, "unsupported");
  assert.deepEqual(invented.evidence, []);
});

test("missed statements are judged in batches, and the judge is not asked when no passage is close", async () => {
  const many = Array.from({ length: 25 }, (_, index) => "Foam midsole fact number " + (index + 1) + " here.");
  const { asked, judge } = fakeJudge();
  const judged = await runCorrectnessChecks(onePost(many.join(" ")), { generate: agreeable(many.map((statement) => ({ assetId: "asset-1", text: statement }))).generate, judge, archive });
  assert.deepEqual(asked.map((call) => call.texts.length), [20, 5]);
  assert.ok(judged.proofReport.claims.every((item) => /missed-claim check found this statement/.test(item.recommendation)), "no web search ran, so it doesn't blame one");

  const unrelated = "Zebras juggle quantum pineapples.";
  const none = fakeJudge();
  const out = await runCorrectnessChecks(onePost(unrelated), { generate: agreeable([{ assetId: "asset-1", text: unrelated }]).generate, judge: none.judge, archive });
  assert.equal(none.asked.length, 0);
  assert.equal(out.proofReport.claims[0].status, "unsupported");
});

test("a judge that can't be reached stops the check, so the worker tries again without spending one", async () => {
  const { generate } = agreeable([{ assetId: "asset-1", text: FOAM }]);
  await assert.rejects(runCorrectnessChecks(onePost(FOAM), { generate, judge: async () => { throw new Error("model down"); }, archive }), /model down/);
});

// Otherwise every check could find something new in posts nobody changed, and never settle.
test("a post is re-read for missed statements only when its text has changed", async () => {
  const { generate, sent } = agreeable();
  const deps = { generate, judge: fakeJudge().judge, archive };
  const first = await runCorrectnessChecks(pack({ claims: [], assets: [asset("asset-1", "One."), asset("asset-2", "Two.")] }), deps);
  const read = () => sent("missed-claims").map((input) => input.assets.map((item) => item.assetId));
  assert.deepEqual(read(), [["asset-1", "asset-2"]]);
  const second = await runCorrectnessChecks(first, deps);
  assert.deepEqual(read().length, 1, "nothing changed, so nothing is re-read");
  await runCorrectnessChecks({ ...second, assets: second.assets.map((item) => (item.id === "asset-2" ? { ...item, copy: "Two, rewritten." } : item)) }, deps);
  assert.deepEqual(read().slice(1), [["asset-2"]]);
  // The record of what was read is saved with the post.
  const saved = ContentAssetSchema.parse({ ...second.assets[0], platform: "X" });
  assert.equal(saved.rereadHash, second.assets[0].rereadHash);
  assert.ok(saved.rereadHash);
});

// REPAIR and STRIP rewrite the posts that are linked to a claim or say it word for word. Another
// post can make the same claim in other words, and nobody changed that post.
const PRICE = "The Tree Runner costs $98.";
const PRICE_QUOTE = "The Tree Runner costs $98 in the US.";
const removed = (id, text) => ({ ...claim(id, text, FOAM_QUOTE, "unsupported"), resolutionStatus: "repaired", repairAction: "removed" });

test("after a repair, the second model looks in every post for what was taken out", async () => {
  const assets = [asset("asset-1", PRICE), asset("asset-2", "It adds no carbon to the air. " + FOAM)];
  const price = { ...claim("claim-1", PRICE, PRICE_QUOTE), contentUsedIn: "asset-1" };
  const { generate, sent } = agreeable([], [
    { assetId: "asset-2", text: "It adds no carbon to the air." },
    { assetId: "asset-2", text: FOAM },
    { assetId: "asset-1", text: "A sentence that no post has." }
  ]);
  const { asked, judge } = fakeJudge({ [FOAM]: { quote: FOAM_QUOTE } });
  const deps = { generate, judge, archive };
  const first = await runCorrectnessChecks(pack({ claims: [price], assets }), deps);
  assert.equal(sent("leftovers").length, 0, "nothing has been taken out yet");

  const repaired = [{ ...first.proofReport.claims[0], replacedTexts: ["The Tree Runner costs $89.", "The Tree Runner costs $90."] }, removed("claim-2", "The Tree Runner is carbon neutral.")];
  const out = await runCorrectnessChecks({ ...first, proofReport: summarizeProof(repaired) }, deps);
  assert.equal(sent("missed-claims").length, 1, "no post changed, so none is re-read for missed claims");
  const [request, ...others] = sent("leftovers");
  assert.equal(others.length, 0);
  // A replaced claim's old words aren't hunted in other wordings: an offline campaign lost 8 of 22
  // posts to true sentences flagged that way. They are checked word for word when the claim is repaired.
  assert.deepEqual(request.takenOut, ["The Tree Runner is carbon neutral."]);
  assert.deepEqual(request.claims.map((item) => item.text), [PRICE]);
  assert.deepEqual(request.assets.map((item) => [item.assetId, item.text.trim()]), assets.map((item) => [item.id, item.copy]));

  // What it finds is checked like any claim, and linked to its post so REPAIR and STRIP can reach it.
  const found = out.proofReport.claims.filter((item) => item.origin === "missed-claim-check");
  assert.deepEqual(found.map((item) => [item.text, item.status]), [["It adds no carbon to the air.", "unsupported"], [FOAM, "supported"]]);
  assert.deepEqual(asked.flatMap((call) => call.texts), ["It adds no carbon to the air.", FOAM]);
  assert.deepEqual(out.assets.map((item) => item.linkedClaims), [[], found.map((item) => item.id)]);
});

test("a statement that a current claim makes hasn't been taken out", async () => {
  const { generate, sent } = agreeable();
  const run = (claims) => runCorrectnessChecks(pack({ claims, assets: [asset("asset-1", PRICE)] }), { generate, judge: fakeJudge().judge, archive });
  // It was replaced by the same words with a better quote, or another claim makes it.
  await run([{ ...claim("claim-1", PRICE, PRICE_QUOTE), replacedTexts: ["the tree runner costs $98"] }]);
  await run([claim("claim-1", PRICE, PRICE_QUOTE), removed("claim-2", PRICE)]);
  assert.equal(sent("leftovers").length, 0);
  // Once no claim makes it, it counts as taken out, and only once.
  await run([removed("claim-1", PRICE), { ...removed("claim-2", PRICE), replacedTexts: [FOAM] }]);
  assert.deepEqual(sent("leftovers").map((input) => input.takenOut), [[PRICE]]);
  // Only replaced wording: nothing to look for.
  await run([{ ...claim("claim-1", PRICE, PRICE_QUOTE), replacedTexts: [FOAM] }]);
  assert.equal(sent("leftovers").length, 1);

  // One that the second model has just found in a post again is a claim, so it isn't a leftover.
  const again = agreeable([{ assetId: "asset-1", text: PRICE }]);
  const out = await runCorrectnessChecks(pack({ claims: [removed("claim-1", PRICE)], assets: [asset("asset-1", PRICE)] }), { generate: again.generate, judge: fakeJudge().judge, archive });
  assert.deepEqual(out.proofReport.claims.map((item) => [item.id, item.resolutionStatus]), [["claim-1", "repaired"], ["claim-missed-1", "unresolved"]]);
  assert.equal(again.sent("leftovers").length, 0);
});

test("a statement found as a missed claim isn't added again as a leftover", async () => {
  const { generate, sent } = agreeable([{ assetId: "asset-1", text: FOAM }], [{ assetId: "asset-1", text: FOAM }]);
  const { judge } = fakeJudge({ [FOAM]: { quote: FOAM_QUOTE } });
  const out = await runCorrectnessChecks(pack({ claims: [removed("claim-1", "Our foam is made from sugar.")], assets: [asset("asset-1", FOAM)] }), { generate, judge, archive });
  assert.deepEqual(sent("leftovers")[0].claims, [{ assetId: "asset-1", text: FOAM }], "it is told about the statement just found");
  assert.deepEqual(out.proofReport.claims.map((item) => item.id), ["claim-1", "claim-missed-1"]);
});

// The first model says which of its own claims are time-sensitive. It never saw a statement found
// later, or the words REPAIR gave a claim, so the second model says it for those.
test("a claim in words the first model never saw is time-sensitive when the second model says so", async () => {
  const listed = claim("claim-1", PRICE, PRICE_QUOTE);
  const reworded = { ...claim("claim-2", "The site lists the Tree Runner at $98.", PRICE_QUOTE), resolutionStatus: "repaired", repairAction: "replaced-with-supported", replacedTexts: ["The Tree Runner is cheap."] };
  const steady = { ...reworded, id: "claim-3", text: "The site lists the Tree Runner's US price." };
  const found = "In the US, it costs $98.";
  const second = agreeable([{ assetId: "asset-1", text: found }], [], [listed.text, reworded.text, found]);
  const deps = { generate: second.generate, judge: fakeJudge({ [found]: { quote: PRICE_QUOTE } }).judge, archive };
  const out = await runCorrectnessChecks(pack({ claims: [listed, reworded, steady], assets: [asset("asset-1", found)] }), deps);
  const after = (id) => out.proofReport.claims.find((item) => item.id === id);
  assert.equal(after("claim-1").status, "supported", "the first model already decided about its own words");
  assert.deepEqual([after("claim-2").status, after("claim-2").resolutionStatus, after("claim-2").repairAction], ["time-sensitive", "unresolved", null]);
  assert.equal(after("claim-2").secondOpinion.agrees, true);
  assert.ok(after("claim-2").archive, "it still has its source, so the source is archived");
  assert.deepEqual([after("claim-3").status, after("claim-3").repairAction], ["supported", "replaced-with-supported"]);
  assert.equal(after("claim-missed-1").status, "time-sensitive");
  assert.equal(out.proofReport.timeSensitive, 2, "both count towards the publisher's limit");
  const asked = second.requests.find((request) => request.step === "second-opinion");
  assert.ok(asked.instructions.includes(CHANGING_DETAIL), "the same definition the other models get");
  // The answer format must carry it: a model only returns the fields its format has.
  assert.equal(asked.schema.parse({ opinions: [{ claimId: "claim-2", agrees: true, timeSensitive: true, reason: "ok" }] }).opinions[0].timeSensitive, true);

  // The answer is kept, and the same words aren't asked about again.
  const again = await runCorrectnessChecks(out, deps);
  assert.equal(second.sent("second-opinion").length, 1);
  assert.equal(again.proofReport.timeSensitive, 2);
});

test("a time-sensitive claim that the second model disagrees with is unsupported", async () => {
  const reworded = { ...claim("claim-1", PRICE, PRICE_QUOTE), replacedTexts: ["It is cheap."] };
  const generate = async (request) => (request.step === "second-opinion"
    ? { output: { opinions: [{ claimId: "claim-1", agrees: false, timeSensitive: true, reason: "not stated" }] }, model: "m" }
    : { output: { missed: [] }, model: "m" });
  const out = await runCorrectnessChecks(pack({ claims: [reworded] }), { generate, judge: fakeJudge().judge, archive });
  assert.equal(out.proofReport.claims[0].status, "unsupported");
});

test("a quote outside every section's text, such as in a heading, still reaches the second model with a passage", async () => {
  const heading = "590+ markets and $450B+ in total volume";
  const [original] = pack({ claims: [] }).sources;
  const source = { ...original, extractedText: "## " + heading + "\nTrade everything from one account." };
  const { generate, sent } = agreeable();
  await runCorrectnessChecks({ ...pack({ claims: [claim("claim-1", "Variational reports 590+ markets.", heading)] }), sources: [source] }, { generate, judge: fakeJudge().judge, archive });
  const [{ sections, claims }] = sent("second-opinion");
  const passage = sections.find((section) => section.id === claims[0].evidence[0].sectionId);
  assert.ok(passage, "the passage the quote belongs to is sent");
  assert.deepEqual([passage.text, passage.source, passage.url], [heading, source.title, source.url]);
});
