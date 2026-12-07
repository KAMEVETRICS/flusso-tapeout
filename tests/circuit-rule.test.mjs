import assert from "node:assert/strict";
import test from "node:test";
import { decodeOutputs, encodeInputs } from "../lib/circuit/encoding.ts";
import { stepNetlist } from "../lib/circuit/netlist.ts";
import { PRESETS, RuleLimitsSchema, allLimits, buildRuleNetlist, canonicalLimits, referenceStep, ruleFailures } from "../lib/circuit/rule.ts";

const bitsOf = (value, n) => Array.from({ length: n }, (_, k) => (value >> k) & 1);
const valueOf = (bits) => bits.reduce((acc, bit, k) => acc | (bit << k), 0);
const ZERO = { unsupported: 0, conflicts: 0, timeSensitive: 0, missingPrimary: false, stale: false, agentMissing: false };

function run(limits, measurementsList, step) {
  let state = [0, 0, 0, 0];
  return measurementsList.map((m) => {
    const r = step(limits, encodeInputs(m), state);
    state = r.nextStateBits;
    return decodeOutputs(r.outputBits).decision;
  });
}
const viaNetlist = (limits) => {
  const { netlist } = buildRuleNetlist(limits);
  return (_l, input, state) => stepNetlist(netlist, 9, 7, input, state);
};

test("allLimits lists 512 distinct rules", () => {
  const all = allLimits();
  assert.equal(all.length, 512);
  assert.equal(new Set(all.map(canonicalLimits)).size, 512);
  for (const limits of all) RuleLimitsSchema.parse(limits);
});

test("presets match the plan", () => {
  // Time-sensitive claims still need a source and are labelled on the receipt; a cap left posts thin.
  assert.deepEqual(PRESETS.strict, { maxUnsupported: 0, maxConflicts: 0, maxTimeSensitive: "any", requirePrimary: true, allowStale: false, requireAgent: true });
  assert.deepEqual(PRESETS.balanced, { maxUnsupported: 0, maxConflicts: 0, maxTimeSensitive: "any", requirePrimary: false, allowStale: true, requireAgent: false });
});

test("canonicalLimits has a fixed key order", () => {
  const shuffled = { requireAgent: true, maxConflicts: 0, allowStale: false, maxUnsupported: 0, requirePrimary: true, maxTimeSensitive: 1 };
  assert.equal(canonicalLimits(shuffled), '{"maxUnsupported":0,"maxConflicts":0,"maxTimeSensitive":1,"requirePrimary":true,"allowStale":false,"requireAgent":true}');
});

test("netlist equals the reference model for all 512 limits × 512 inputs × 16 states", () => {
  const inputs = Array.from({ length: 512 }, (_, v) => bitsOf(v, 9));
  const states = Array.from({ length: 16 }, (_, v) => bitsOf(v, 4));
  for (const limits of allLimits()) {
    const { netlist } = buildRuleNetlist(limits);
    for (const input of inputs) {
      for (const state of states) {
        const got = stepNetlist(netlist, 9, 7, input, state);
        const want = referenceStep(limits, input, state);
        if (valueOf(got.outputBits) !== valueOf(want.outputBits) || valueOf(got.nextStateBits) !== valueOf(want.nextStateBits)) {
          assert.fail(`mismatch for ${canonicalLimits(limits)} input ${valueOf(input)} state ${valueOf(state)}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
        }
      }
    }
  }
});

test("exactly one decision bit for every limit, input and state", () => {
  for (const limits of allLimits()) {
    for (let i = 0; i < 512; i++) {
      for (let s = 0; s < 16; s++) {
        const { outputBits } = referenceStep(limits, bitsOf(i, 9), bitsOf(s, 4));
        const decisions = outputBits[0] + outputBits[1] + outputBits[2] + outputBits[3];
        if (decisions !== 1) assert.fail(`${decisions} decision bits for ${canonicalLimits(limits)} input ${i} state ${s}`);
      }
    }
  }
});

test("fail, fail, fail, pass gives REPAIR, REPAIR, STRIP, PUBLISH", () => {
  const fail = { ...ZERO, unsupported: 1 };
  const expected = ["REPAIR", "REPAIR", "STRIP", "PUBLISH"];
  assert.deepEqual(run(PRESETS.strict, [fail, fail, fail, ZERO], referenceStep), expected);
  assert.deepEqual(run(PRESETS.strict, [fail, fail, fail, ZERO], viaNetlist(PRESETS.strict)), expected);
});

test("fail ×4 then pass gives REPAIR, REPAIR, STRIP, HOLD, HOLD", () => {
  const fail = { ...ZERO, conflicts: 2 };
  const expected = ["REPAIR", "REPAIR", "STRIP", "HOLD", "HOLD"];
  assert.deepEqual(run(PRESETS.strict, [fail, fail, fail, fail, ZERO], referenceStep), expected);
  assert.deepEqual(run(PRESETS.strict, [fail, fail, fail, fail, ZERO], viaNetlist(PRESETS.strict)), expected);
});

test('"any" never fails on its own count', () => {
  const limits = { maxUnsupported: "any", maxConflicts: "any", maxTimeSensitive: "any", requirePrimary: false, allowStale: true, requireAgent: false };
  const { outputBits } = referenceStep(limits, encodeInputs({ ...ZERO, unsupported: 3, conflicts: 3, timeSensitive: 3, missingPrimary: true, stale: true, agentMissing: true }), [0, 0, 0, 0]);
  assert.deepEqual(decodeOutputs(outputBits), { decision: "PUBLISH", failClaims: false, failSources: false, failAgent: false });
});

test("each limit fails exactly above its value", () => {
  for (const [max, failsAt] of [[0, [1, 2, 3]], [1, [2, 3]], [2, [3]]]) {
    const limits = { ...PRESETS.balanced, maxTimeSensitive: max };
    for (const count of [0, 1, 2, 3]) {
      const { outputBits } = referenceStep(limits, encodeInputs({ ...ZERO, timeSensitive: count }), [0, 0, 0, 0]);
      assert.equal(decodeOutputs(outputBits).failClaims, failsAt.includes(count), `max ${max}, count ${count}`);
    }
  }
});

test("every rule has exactly 4 LATCH and at most 120 NAND", () => {
  let largest = 0;
  for (const limits of allLimits()) {
    const { nNand, nLatch } = buildRuleNetlist(limits);
    assert.equal(nLatch, 4);
    assert.ok(nNand <= 120, `${nNand} NAND for ${canonicalLimits(limits)}`);
    largest = Math.max(largest, nNand);
  }
  assert.ok(largest > 0);
});

test("ruleFailures says which limits the measurements break, without using a check", () => {
  const clean = { unsupported: 0, conflicts: 0, timeSensitive: 0, missingPrimary: false, stale: false, agentMissing: false };
  const flags = (failClaims, failSources, failAgent) => ({ failClaims, failSources, failAgent });
  assert.deepEqual(ruleFailures(PRESETS.strict, clean), flags(false, false, false));
  assert.deepEqual(ruleFailures({ ...PRESETS.strict, maxTimeSensitive: 1 }, { ...clean, timeSensitive: 1 }), flags(false, false, false), "at the limit is allowed");
  assert.deepEqual(ruleFailures({ ...PRESETS.strict, maxTimeSensitive: 1 }, { ...clean, timeSensitive: 2 }), flags(true, false, false));
  assert.deepEqual(ruleFailures(PRESETS.strict, { ...clean, unsupported: 1 }), flags(true, false, false));
  assert.deepEqual(ruleFailures(PRESETS.strict, { ...clean, stale: true }), flags(false, true, false));
  assert.deepEqual(ruleFailures(PRESETS.strict, { ...clean, agentMissing: true }), flags(false, false, true));
  assert.deepEqual(ruleFailures(PRESETS.balanced, { ...clean, timeSensitive: 3, stale: true, missingPrimary: true, agentMissing: true }), flags(false, false, false));
});
