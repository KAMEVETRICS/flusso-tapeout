/* global setTimeout */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";
import { after, before, test } from "node:test";
import { URL } from "node:url";
import { PRESETS } from "../lib/circuit/rule.ts";
import { limitsFromEnglish } from "../lib/rules/from-english.ts";
import { previewLimits } from "../lib/rules/preview.ts";
import { useTestDatabase } from "./helpers/test-database.mjs";

process.env.PUBLIC_BASE_URL = "https://flusso.example";
const english = JSON.parse(readFileSync(new URL("./fixtures/rules/english-old-sources.json", import.meta.url), "utf8"));
const KEEPER = "0x5555555555555555555555555555555555555555";
const SIGNATURE = "0x" + "11".repeat(65);
const RELAXED = { ...PRESETS.strict, maxTimeSensitive: 2, allowStale: true };

let database;
let publishers;
let users;
before(async () => {
  database = await useTestDatabase();
  await (await import("../lib/accounts/schema.ts")).ensureAccountSchema();
  publishers = await import("../lib/publishers/store.ts");
  users = await import("../lib/accounts/users.ts");
});
after(async () => { await database.close(); });

async function newPublisher(input = { kind: "brand", name: "Allbirds", website: "https://www.allbirds.com", xHandle: "@allbirds" }) {
  const owner = "0x" + randomBytes(20).toString("hex");
  const { workspaceId } = await users.ensureUser(owner);
  return { owner, workspaceId, publisher: await publishers.createPublisher(workspaceId, input) };
}
async function onboarded() {
  const made = await newPublisher();
  await publishers.publisherStore().update(made.publisher.id, { keeper: KEEPER, homeCircuitId: 40n, ruleCircuitId: 40n });
  return made;
}
// A stand-in for the chain: records calls; the relay fails while `failRelay` is set.
function fakeChain({ rule = 40n } = {}) {
  const calls = [];
  const chain = {
    calls,
    failRelay: false,
    onChainRule: rule,
    processor: "0x7777777777777777777777777777777777777777",
    async tapeOutRule(limits) { calls.push(["tapeOutRule", limits]); return 77n + BigInt(calls.filter((c) => c[0] === "tapeOutRule").length - 1); },
    async typedData(keeper, action, deadline) { calls.push(["typedData", keeper, action.kind, deadline]); return { primaryType: action.kind, message: { ...action, deadline } }; },
    async relay(keeper, action, deadline, signature) {
      calls.push(["relay", keeper, action.kind, signature]);
      if (chain.failRelay) throw new Error("The contract function \"setRuleBySig\" reverted. Error: BadSignature()");
      if (action.kind === "SetRule") chain.onChainRule = action.circuitId;
      return "0x" + "ab".repeat(32);
    },
    async readRule() { return chain.onChainRule; },
    async readWithdrawn() { return false; },
    now: () => new Date("2026-11-27T12:00:00.000Z")
  };
  return chain;
}

// The spec's formulas (§6.4), applied directly to each input's measurements.
function bruteForce(limits) {
  const over = (count, max) => max !== "any" && count > max;
  const result = { passes: 0, fails: 0, failReasons: { claims: 0, sources: 0, agent: 0 } };
  for (let input = 0; input < 512; input += 1) {
    const bit = (k) => (input >> k) & 1;
    const failClaims = over(bit(0) + 2 * bit(1), limits.maxUnsupported) || over(bit(2) + 2 * bit(3), limits.maxConflicts) || over(bit(4) + 2 * bit(5), limits.maxTimeSensitive);
    const failSources = (limits.requirePrimary && bit(6) === 1) || (!limits.allowStale && bit(7) === 1);
    const failAgent = limits.requireAgent && bit(8) === 1;
    if (failClaims || failSources || failAgent) result.fails += 1; else result.passes += 1;
    if (failClaims) result.failReasons.claims += 1;
    if (failSources) result.failReasons.sources += 1;
    if (failAgent) result.failReasons.agent += 1;
  }
  return result;
}

test("strict preview counts match a brute-force count over referenceStep", () => {
  assert.deepEqual(previewLimits(PRESETS.strict), bruteForce(PRESETS.strict));
  assert.deepEqual(previewLimits(PRESETS.strict), { passes: 4, fails: 508, failReasons: { claims: 480, sources: 384, agent: 256 } });
  const capped = { ...PRESETS.strict, maxTimeSensitive: 1 };
  assert.deepEqual(previewLimits(capped), bruteForce(capped));
  assert.deepEqual(previewLimits(capped), { passes: 2, fails: 510, failReasons: { claims: 496, sources: 384, agent: 256 } });
  for (const limits of [PRESETS.balanced, RELAXED, { ...PRESETS.strict, maxUnsupported: "any", maxConflicts: 1 }]) {
    assert.deepEqual(previewLimits(limits), bruteForce(limits), JSON.stringify(limits));
  }
});

test("English \"no unsupported claims, up to two time-sensitive, old sources are fine\" maps to the expected limits", async () => {
  const requests = [];
  const generate = async (request) => { requests.push(request); return { output: english.output, model: english.model }; };
  assert.deepEqual(await limitsFromEnglish(english.text, generate), english.expected);
  assert.equal(requests[0].step, "rule-from-english");
  assert.equal(requests[0].input.rule, english.text);
  await assert.rejects(limitsFromEnglish("   ", generate), /Describe/);
});

test("an invalid X handle is rejected", async () => {
  await assert.rejects(newPublisher({ kind: "creator", name: "Coach Ada", xHandle: "@not-a-handle!" }), /X handle/);
  await assert.rejects(newPublisher({ kind: "creator", name: "Coach Ada", xHandle: "@sixteencharacters" }), /X handle/);
  await assert.rejects(newPublisher({ kind: "brand", name: "Brand", website: "ftp://brand.example" }), /http/);
  await assert.rejects(newPublisher({ kind: "brand", name: "x".repeat(81) }), /name/);
  const { publisher, owner } = await newPublisher({ kind: "creator", name: "Coach Ada", xHandle: "coach_ada", website: "" });
  assert.deepEqual([publisher.xHandle, publisher.website, publisher.authorityWallet.toLowerCase()], ["@coach_ada", null, owner]);
  assert.deepEqual(publisher.limits, PRESETS.strict);
  assert.equal(publisher.staleDays, 30);
});

// Every new rule circuit costs Flusso BEM and OKB. The keeper accepts any circuit of the rule's shape,
// so one taped out for some limits serves every publisher that asks for the same limits.
test("a rule circuit Flusso already taped out for the same limits is reused, for any publisher", async () => {
  const limits = { ...PRESETS.strict, maxConflicts: 2, requireAgent: false };
  const a = await onboarded();
  const first = await publishers.setLimits(a.publisher.id, limits, fakeChain());
  const b = await onboarded();
  const chainB = fakeChain();
  const second = await publishers.setLimits(b.publisher.id, limits, chainB);
  assert.equal(second.pendingRule.circuitId, first.pendingRule.circuitId);
  assert.equal(chainB.calls.some((call) => call[0] === "tapeOutRule"), false, "no second tape-out");
  assert.deepEqual((await publishers.getPublisher(b.publisher.id)).pendingRule, { circuitId: first.pendingRule.circuitId, limits });
  const elsewhere = { ...fakeChain(), processor: "0x8888888888888888888888888888888888888888" };
  const c = await onboarded();
  await publishers.setLimits(c.publisher.id, limits, elsewhere);
  assert.equal(elsewhere.calls.filter((call) => call[0] === "tapeOutRule").length, 1, "a circuit on another processor is not this one");
});

test("new rule circuits are limited per publisher per day", async () => {
  const { publisher } = await onboarded();
  const chain = fakeChain();
  const fresh = (k) => ({ maxUnsupported: [0, 1, 2][k % 3], maxConflicts: "any", maxTimeSensitive: "any", requirePrimary: false, allowStale: true, requireAgent: k >= 4 });
  for (let k = 0; k < 3; k += 1) await publishers.setLimits(publisher.id, fresh(k), chain);
  await assert.rejects(publishers.setLimits(publisher.id, fresh(5), chain), (error) => error.status === 429);
  assert.equal(chain.calls.filter((call) => call[0] === "tapeOutRule").length, 3);
});

test("before onboarding, new limits are stored with no chain call", async () => {
  const { publisher } = await newPublisher();
  const chain = fakeChain();
  assert.deepEqual(await publishers.setLimits(publisher.id, RELAXED, chain), { pendingRule: null });
  assert.deepEqual((await publishers.getPublisher(publisher.id)).limits, RELAXED);
  assert.deepEqual(chain.calls, []);
});

test("after onboarding, a limits change tapes out a new rule and waits for the authority's signature", async () => {
  const { publisher } = await onboarded();
  const chain = fakeChain();
  const { pendingRule } = await publishers.setLimits(publisher.id, RELAXED, chain);
  assert.equal(pendingRule.circuitId, 77n);
  assert.equal(pendingRule.deadline, BigInt(Date.parse("2026-11-27T13:00:00.000Z") / 1000), "the signature is good for an hour");
  assert.deepEqual(chain.calls.map((c) => c[0]), ["tapeOutRule", "typedData"]);
  assert.deepEqual(chain.calls[1].slice(1, 3), [KEEPER, "SetRule"]);
  const stored = await publishers.getPublisher(publisher.id);
  assert.deepEqual(stored.limits, PRESETS.strict, "the rule in force does not change yet");
  assert.equal(stored.ruleCircuitId, 40n);
  assert.deepEqual(stored.pendingRule, { circuitId: 77n, limits: RELAXED });

  const again = await publishers.setLimits(publisher.id, RELAXED, chain);
  assert.equal(again.pendingRule.circuitId, 77n, "asking again reuses the circuit already taped out");
  assert.equal(chain.calls.filter((c) => c[0] === "tapeOutRule").length, 1);
});

test("stored limits change only after the relayed setRule succeeds", async () => {
  const { publisher } = await onboarded();
  const chain = fakeChain();
  const { pendingRule } = await publishers.setLimits(publisher.id, RELAXED, chain);
  chain.failRelay = true;
  await assert.rejects(publishers.confirmRuleChange(publisher.id, pendingRule.circuitId, pendingRule.deadline, SIGNATURE, chain), /signature/);
  assert.deepEqual((await publishers.getPublisher(publisher.id)).limits, PRESETS.strict);

  chain.failRelay = false;
  assert.equal(await publishers.confirmRuleChange(publisher.id, pendingRule.circuitId, pendingRule.deadline, SIGNATURE, chain), "0x" + "ab".repeat(32));
  const stored = await publishers.getPublisher(publisher.id);
  assert.deepEqual([stored.limits, stored.ruleCircuitId, stored.pendingRule], [RELAXED, 77n, null]);
  await assert.rejects(publishers.confirmRuleChange(publisher.id, 77n, pendingRule.deadline, SIGNATURE, chain), /no pending rule change/);
});

test("a rule change the chain already made is recorded without relaying again", async () => {
  const { publisher } = await onboarded();
  const chain = fakeChain();
  const { pendingRule } = await publishers.setLimits(publisher.id, RELAXED, chain);
  chain.onChainRule = pendingRule.circuitId;
  assert.equal(await publishers.confirmRuleChange(publisher.id, pendingRule.circuitId, pendingRule.deadline, SIGNATURE, chain), null);
  assert.equal(chain.calls.some((c) => c[0] === "relay"), false);
  assert.deepEqual((await publishers.getPublisher(publisher.id)).limits, RELAXED);
});

test("going back to the limits in force cancels the pending change", async () => {
  const { publisher } = await onboarded();
  const chain = fakeChain();
  await publishers.setLimits(publisher.id, RELAXED, chain);
  assert.deepEqual(await publishers.setLimits(publisher.id, PRESETS.strict, chain), { pendingRule: null });
  assert.equal((await publishers.getPublisher(publisher.id)).pendingRule, null);
});

test("one change at a time per publisher", async () => {
  const { publisher } = await newPublisher();
  const store = publishers.publisherStore();
  let release;
  const first = store.withLock(publisher.id, () => new Promise((resolve) => { release = resolve; }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  await assert.rejects(store.withLock(publisher.id, async () => "second"), /Another change/);
  release("first");
  assert.equal(await first, "first");
  assert.equal(await store.withLock(publisher.id, async () => "third"), "third", "the lock is released afterwards");
});

test("withdrawing relays the authority's signature, and the rule can no longer change", async () => {
  const { publisher } = await onboarded();
  const chain = fakeChain();
  const { typedData, deadline } = await publishers.withdrawTypedData(publisher.id, chain);
  assert.equal(typedData.primaryType, "WithdrawCircuit");
  assert.equal(await publishers.confirmWithdraw(publisher.id, deadline, SIGNATURE, chain), "0x" + "ab".repeat(32));
  assert.ok((await publishers.getPublisher(publisher.id)).withdrawnAt);
  await assert.rejects(publishers.setLimits(publisher.id, RELAXED, chain), /withdrawn/);
});
