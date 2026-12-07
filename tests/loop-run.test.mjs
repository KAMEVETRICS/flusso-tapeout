import assert from "node:assert/strict";
import test from "node:test";
import { describeInputs, encodeInputs } from "../lib/circuit/encoding.ts";
import { PRESETS } from "../lib/circuit/rule.ts";
import { KeeperInterferenceError, LoopInvariantError, runVerificationLoop } from "../lib/loop/run-loop.ts";
import { createSimulatorKeeper, SIMULATED_OPERATOR, SIMULATED_RULE } from "../lib/loop/simulator-keeper.ts";
import { summarizeProof } from "../lib/proof.ts";

// The publisher's own wallet: its authority over the keeper may check, change the rule or withdraw.
const AUTHORITY = "0x00000000000000000000000000000000000a0001";

const NOW = new Date("2026-11-27T12:00:00.000Z");
const CAMPAIGN = "0f6b1c2d3e4f40718293a4b5c6d7e8f9";
const UNSUPPORTED = { id: "c1", text: "Claim", contentUsedIn: "asset-1", claimKind: "statistic", checkedAt: "", confidence: 30, status: "unsupported", resolutionStatus: "unresolved", repairAction: null, repairNote: "", repairedAt: null, recommendation: "", evidence: [] };
const CLEAN = { unsupported: 0, conflicts: 0, timeSensitive: 0, missingPrimary: false, stale: false, agentMissing: false };
const FAILING = encodeInputs({ ...CLEAN, unsupported: 1 });
const PASSING = encodeInputs(CLEAN);
const basePack = () => ({ sources: [], proofReport: summarizeProof([]), agentPlan: { runId: "r" }, version: 0 });

// The correctness stand-in decides each check: 1 leaves an unsupported claim, 0 leaves none.
function harness({ script, keeper = createSimulatorKeeper(PRESETS.strict), recordedChecks = [], actionError = null, fromBlock = 0n, allowedRules = [SIMULATED_RULE], onAction = () => {}, limits = PRESETS.strict, stripped = null } = {}) {
  const events = [];
  const recorded = [];
  const saved = [];
  const checkKeeper = {
    operator: keeper.operator,
    config: () => keeper.config(),
    state: (id) => keeper.state(id),
    history: (id, fromBlock) => keeper.history(id, fromBlock),
    async check(id, bits) { events.push("check"); return keeper.check(id, bits); }
  };
  const deps = {
    keeper: checkKeeper,
    async correctness(pack) {
      events.push("correctness");
      if (!script.length) throw new Error("correctness ran more often than the test expects");
      return { ...pack, proofReport: summarizeProof(script.shift() ? [UNSUPPORTED] : []) };
    },
    actions: {
      async repair(pack) { events.push("repair"); onAction(); if (actionError) throw actionError; return { pack: { ...pack, version: pack.version + 1 }, summary: "repaired " + (pack.version + 1) }; },
      async strip(pack, out) { events.push("strip"); stripped?.push(out); onAction(); return { pack: { ...pack, version: pack.version + 1 }, summary: "stripped" }; }
    },
    async recordCheck(record) { recorded.push(structuredCloneable(record)); },
    async savePack(pack) { saved.push(pack); },
    now: () => NOW
  };
  const run = (pack = basePack()) => runVerificationLoop({ campaignId: CAMPAIGN, pack, staleDays: 30, recordedChecks, fromBlock, allowedRules, limits }, deps);
  return { run, deps, events, recorded, saved, keeper };
}
const structuredCloneable = (record) => JSON.parse(JSON.stringify(record));
const decisions = (checks) => checks.map((check) => check.output.decision);

test("a clean campaign publishes on the first check", async () => {
  const h = harness({ script: [0] });
  const outcome = await h.run();
  assert.equal(outcome.result, "approved");
  assert.deepEqual(decisions(outcome.checks), ["PUBLISH"]);
  assert.deepEqual(h.events, ["correctness", "check"]);
  assert.deepEqual(outcome.checks[0].measurements, CLEAN);
  assert.equal(h.recorded.length, 1);
  assert.equal(h.saved.length, 1, "the checked pack is saved before the check");
});

test("fail, fail, fail, pass gives REPAIR, REPAIR, STRIP, PUBLISH, with three actions run", async () => {
  const h = harness({ script: [1, 1, 1, 0] });
  const outcome = await h.run();
  assert.equal(outcome.result, "approved");
  assert.deepEqual(decisions(outcome.checks), ["REPAIR", "REPAIR", "STRIP", "PUBLISH"]);
  assert.deepEqual(h.events.filter((event) => event === "repair" || event === "strip"), ["repair", "repair", "strip"]);
  assert.deepEqual(outcome.checks.map((check) => check.action), ["repaired 1", "repaired 2", "stripped", null]);
  assert.deepEqual(outcome.checks.map((check) => check.attempt), [1, 2, 3, 4]);
  assert.equal(outcome.pack.version, 3, "the loop returns the pack the last check measured");
});

test("four failures hold, after stripping at most twice more", async () => {
  const h = harness({ script: [1, 1, 1, 1, 1, 1] });
  const outcome = await h.run();
  assert.equal(outcome.result, "held");
  assert.deepEqual(decisions(outcome.checks), ["REPAIR", "REPAIR", "STRIP", "HOLD"]);
  assert.deepEqual(h.events.filter((event) => event === "repair" || event === "strip"), ["repair", "repair", "strip", "strip", "strip"]);
  assert.equal(outcome.checks.length, 4, "the extra strips use no checks");
});

// A post rewritten by STRIP can say something new that fails, and only one check is left after it.
test("after STRIP, what still fails is stripped again before the last check", async () => {
  const stripped = [];
  const h = harness({ script: [1, 1, 1, 1, 0], stripped });
  const outcome = await h.run();
  assert.equal(outcome.result, "approved");
  assert.deepEqual(decisions(outcome.checks), ["REPAIR", "REPAIR", "STRIP", "PUBLISH"]);
  assert.deepEqual(h.events.slice(-6), ["check", "strip", "correctness", "strip", "correctness", "check"]);
  assert.deepEqual(outcome.checks[3].measurements, CLEAN, "the last check measures what is left");
  assert.equal(outcome.pack.version, 4);
  assert.deepEqual([h.saved.at(-1).version, h.saved.at(-1).proofReport.unsupported], [4, 0], "and it is saved first");
  // The receipt says what was done, and the second strip is told what fails now.
  assert.equal(outcome.checks[2].action, "stripped After a recheck: stripped");
  assert.equal(h.recorded.filter((record) => record.attempt === 3).at(-1).action, "stripped After a recheck: stripped");
  assert.deepEqual([stripped[1].decision, stripped[1].failClaims, stripped[1].failSources], ["STRIP", true, false]);
});

test("an extra strip is saved before it is recorded, and is told what fails now", async () => {
  const stripped = [];
  const h = harness({ script: [1, 1, 1, 1, 0], stripped });
  // Pretend the third check failed on its sources, so the claims failing now are new.
  const { check } = h.deps.keeper;
  h.deps.keeper.check = async (id, bits) => {
    const result = await check(id, bits);
    return result.attempt === 3 ? { ...result, output: { ...result.output, failClaims: false, failSources: true } } : result;
  };
  const savedWhenRecorded = [];
  const { recordCheck } = h.deps;
  h.deps.recordCheck = async (record) => {
    savedWhenRecorded.push([record.action, h.saved.at(-1).version]);
    await recordCheck(record);
  };
  await h.run();
  assert.deepEqual([stripped[1].failClaims, stripped[1].failSources], [true, false]);
  assert.deepEqual(savedWhenRecorded.find(([action]) => action?.includes("After a recheck")), ["stripped After a recheck: stripped", 4]);
});

test("stripping again stops when there is nothing more it can take out", async () => {
  const h = harness({ script: [1, 1, 1, 1] });
  const first = h.deps.actions.strip;
  let calls = 0;
  h.deps.actions.strip = async (pack, out) => (calls++ === 0 ? first(pack, out) : { pack, summary: "nothing left" });
  const outcome = await h.run();
  assert.equal(outcome.result, "held");
  assert.equal(calls, 2);
  assert.equal(outcome.checks[2].action, "stripped");
});

test("only what breaks the publisher's own limits is stripped again", async () => {
  const h = harness({ script: [1, 1, 1, 1], limits: { ...PRESETS.strict, maxUnsupported: "any" } });
  await h.run();
  assert.equal(h.events.filter((event) => event === "strip").length, 1);
});

test("a worker restarted after STRIP still strips again before the last check", async () => {
  const keeper = createSimulatorKeeper(PRESETS.strict);
  const before = harness({ script: [1, 1, 1], keeper });
  await assert.rejects(before.run(), /correctness ran more often/);
  const recordedChecks = [1, 2, 3].map((attempt) => before.recorded.filter((record) => record.attempt === attempt).at(-1));
  const h = harness({ script: [1, 0], keeper, recordedChecks });
  const outcome = await h.run(before.saved.at(-1));
  assert.equal(outcome.result, "approved");
  assert.deepEqual(h.events, ["correctness", "strip", "correctness", "check"]);
});

test("correctness runs before every measurement", async () => {
  const h = harness({ script: [1, 1, 1, 0] });
  await h.run();
  assert.deepEqual(h.events, ["correctness", "check", "repair", "correctness", "check", "repair", "correctness", "check", "strip", "correctness", "check"]);
});

test("resumes from the keeper's on-chain history", async () => {
  const keeper = createSimulatorKeeper(PRESETS.strict);
  const first = await keeper.check(CAMPAIGN, FAILING);
  await keeper.check(CAMPAIGN, FAILING);
  const recordedChecks = [{ attempt: 1, measurements: describeInputs(first.inputBits), inputBits: first.inputBits, output: first.output, txHash: first.txHash, action: "repaired 1" }];
  const h = harness({ script: [0], keeper, recordedChecks });
  const outcome = await h.run({ ...basePack(), version: 1 });
  assert.deepEqual(h.recorded.map((record) => [record.attempt, record.action]), [[2, null], [2, "repaired 2"], [3, null]], "the missing check is recorded, its action run, then checking continues");
  assert.deepEqual(h.events, ["repair", "correctness", "check"]);
  assert.equal(outcome.result, "approved");
  assert.deepEqual(outcome.checks.map((check) => [check.attempt, check.output.decision]), [[1, "REPAIR"], [2, "REPAIR"], [3, "PUBLISH"]]);
});

test("an approved campaign is not checked again", async () => {
  const keeper = createSimulatorKeeper(PRESETS.strict);
  const done = await keeper.check(CAMPAIGN, PASSING);
  const recordedChecks = [{ attempt: 1, measurements: CLEAN, inputBits: done.inputBits, output: done.output, txHash: done.txHash, action: null }];
  const h = harness({ script: [], keeper, recordedChecks });
  const outcome = await h.run();
  assert.equal(outcome.result, "approved");
  assert.deepEqual(h.events, []);
  assert.equal(outcome.checks.length, 1);
});

test("a held campaign is not checked again", async () => {
  const keeper = createSimulatorKeeper(PRESETS.strict);
  for (let k = 0; k < 4; k += 1) await keeper.check(CAMPAIGN, FAILING);
  const h = harness({ script: [], keeper });
  const outcome = await h.run();
  assert.equal(outcome.result, "held");
  assert.deepEqual(h.events, []);
  assert.equal(h.recorded.length, 4, "the checks the database lacked are recorded from the chain");
});

test("never more than four checks", async () => {
  let attempts = 0;
  const repairForever = {
    operator: SIMULATED_OPERATOR,
    async config() { return { rule: SIMULATED_RULE, operator: SIMULATED_OPERATOR, withdrawn: false }; },
    async state() { return { attempts, status: attempts ? "checking" : "none" }; },
    async history() { return []; },
    async check(_id, bits) {
      attempts += 1;
      return { attempt: attempts, inputBits: bits, output: { decision: "REPAIR", failClaims: true, failSources: false, failAgent: false }, txHash: "0x" + String(attempts).padStart(64, "0"), blockNumber: BigInt(attempts), sender: SIMULATED_OPERATOR };
    }
  };
  const h = harness({ script: [1, 1, 1, 1, 1], keeper: repairForever });
  await assert.rejects(h.run(), LoopInvariantError);
  assert.equal(h.events.filter((event) => event === "check").length, 4);
});

test("an action that throws leaves its check open, and the next run retries it", async () => {
  const store = new Map();
  const h = harness({ script: [1], actionError: new Error("connect ETIMEDOUT") });
  const record = h.recorded;
  await assert.rejects(h.run(), /ETIMEDOUT/);
  for (const entry of record) store.set(entry.attempt, entry);
  assert.equal(store.get(1).action, null);

  const retry = harness({ script: [0], keeper: h.keeper, recordedChecks: [...store.values()] });
  const outcome = await retry.run();
  assert.deepEqual(retry.events, ["repair", "correctness", "check"]);
  assert.deepEqual(outcome.checks.map((check) => [check.output.decision, check.action]), [["REPAIR", "repaired 1"], ["PUBLISH", null]]);
});

test("a recorded check the chain does not match stops the loop", async () => {
  const keeper = createSimulatorKeeper(PRESETS.strict);
  const first = await keeper.check(CAMPAIGN, FAILING);
  const recordedChecks = [{ attempt: 1, measurements: describeInputs(first.inputBits), inputBits: first.inputBits, output: first.output, txHash: "0x" + "ab".repeat(32), action: "repaired 1" }];
  const h = harness({ script: [0], keeper, recordedChecks });
  await assert.rejects(h.run(), LoopInvariantError);
  assert.deepEqual(h.events, []);
});

test("the simulator keeper refuses a closed campaign, like the contract", async () => {
  const keeper = createSimulatorKeeper(PRESETS.strict);
  await keeper.check(CAMPAIGN, PASSING);
  assert.deepEqual(await keeper.state(CAMPAIGN), { attempts: 1, status: "approved" });
  await assert.rejects(keeper.check(CAMPAIGN, PASSING), /closed/i);
});

// The publisher's authority may call the keeper too. Flusso acts only on checks it sent itself, so a
// customer cannot drive their own campaign to HOLD (and a refund) or slip in a passing check.
test("a check sent by anyone but Flusso's operator stops the loop as interference", async () => {
  const keeper = createSimulatorKeeper(PRESETS.strict);
  await keeper.checkAs(AUTHORITY, CAMPAIGN, FAILING);
  const h = harness({ script: [0], keeper });
  await assert.rejects(h.run(), (error) => error instanceof KeeperInterferenceError && error.message.includes(AUTHORITY));
  assert.deepEqual(h.events, [], "nothing is measured or checked");
});

test("checks made before the order's first block count as interference", async () => {
  const keeper = createSimulatorKeeper(PRESETS.strict);
  for (let k = 0; k < 4; k += 1) await keeper.checkAs(AUTHORITY, CAMPAIGN, FAILING);
  assert.equal((await keeper.state(CAMPAIGN)).status, "held");
  const h = harness({ script: [0], keeper, fromBlock: 100n });
  await assert.rejects(h.run(), (error) => error instanceof KeeperInterferenceError && /4 checks/.test(error.message));
});

test("a withdrawn circuit or a new operator stops the loop before its next check", async () => {
  for (const patch of [{ withdrawn: true }, { operator: AUTHORITY }]) {
    const keeper = createSimulatorKeeper(PRESETS.strict);
    keeper.setConfig(patch);
    const h = harness({ script: [0], keeper });
    await assert.rejects(h.run(), KeeperInterferenceError, JSON.stringify(patch));
    assert.equal(h.events.includes("check"), false, JSON.stringify(patch));
  }
  // Mid-run: the publisher withdraws while Flusso repairs after the first check.
  const keeper = createSimulatorKeeper(PRESETS.strict);
  const h = harness({ script: [1, 0], keeper, onAction: () => keeper.setConfig({ withdrawn: true }) });
  await assert.rejects(h.run(), KeeperInterferenceError);
  assert.equal(h.events.filter((event) => event === "check").length, 1, "the second check is never sent");
});

test("a rule Flusso did not set for the publisher stops the loop before the first check", async () => {
  const keeper = createSimulatorKeeper(PRESETS.strict);
  keeper.setConfig({ rule: 999n });
  const h = harness({ script: [0], keeper });
  await assert.rejects(h.run(), (error) => error instanceof KeeperInterferenceError && /999/.test(error.message));
  assert.deepEqual(h.events, ["correctness"]);
  const allowed = harness({ script: [0], keeper, allowedRules: [SIMULATED_RULE, 999n] });
  assert.equal((await allowed.run()).result, "approved", "a rule Flusso set (a confirmed or pending change) is fine");
});

test("a history that starts after attempt 1 means someone checked before Flusso's first block", async () => {
  const keeper = createSimulatorKeeper(PRESETS.strict);
  await keeper.checkAs(AUTHORITY, CAMPAIGN, FAILING);
  const ours = await keeper.check(CAMPAIGN, FAILING);
  const h = harness({ script: [0], keeper, fromBlock: ours.blockNumber });
  await assert.rejects(h.run(), (error) => error instanceof KeeperInterferenceError && /from before block/.test(error.message));
});
