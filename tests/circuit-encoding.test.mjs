import assert from "node:assert/strict";
import test from "node:test";
import { CHECK_INPUT_VERSION, N_IN, N_OUT, N_STATE, decodeOutputs, describeInputs, encodeInputs } from "../lib/circuit/encoding.ts";

const bitsOf = (value, n) => Array.from({ length: n }, (_, k) => (value >> k) & 1);

test("version 1 has 9 inputs, 7 outputs and 4 latches", () => {
  assert.deepEqual([CHECK_INPUT_VERSION, N_IN, N_OUT, N_STATE], [1, 9, 7, 4]);
});

test("counts saturate at 3", () => {
  assert.deepEqual(encodeInputs({ unsupported: 7, conflicts: 0, timeSensitive: 2, missingPrimary: true, stale: false, agentMissing: true }), [1,1, 0,0, 0,1, 1, 0, 1]);
});

test("bit 0 of each count is its least significant bit", () => {
  assert.deepEqual(encodeInputs({ unsupported: 1, conflicts: 2, timeSensitive: 0, missingPrimary: false, stale: true, agentMissing: false }), [1,0, 0,1, 0,0, 0, 1, 0]);
});

test("encodeInputs rejects negative or fractional counts", () => {
  const base = { unsupported: 0, conflicts: 0, timeSensitive: 0, missingPrimary: false, stale: false, agentMissing: false };
  assert.throws(() => encodeInputs({ ...base, conflicts: -1 }), /count/i);
  assert.throws(() => encodeInputs({ ...base, unsupported: 1.5 }), /count/i);
});

test("decodeOutputs reads the decision and flags", () => {
  assert.deepEqual(decodeOutputs([0,1,0,0,1,0,0]), { decision: "REPAIR", failClaims: true, failSources: false, failAgent: false });
  assert.deepEqual(decodeOutputs([1,0,0,0,0,0,0]), { decision: "PUBLISH", failClaims: false, failSources: false, failAgent: false });
  assert.deepEqual(decodeOutputs([0,0,0,1,0,1,1]), { decision: "HOLD", failClaims: false, failSources: true, failAgent: true });
});

test("decodeOutputs rejects zero or two decision bits", () => {
  assert.throws(() => decodeOutputs([0,0,0,0,1,0,0]), /exactly one decision/i);
  assert.throws(() => decodeOutputs([1,0,1,0,0,0,0]), /exactly one decision/i);
  assert.throws(() => decodeOutputs([1,0,0,0]), /7 bits/i);
});

test("describeInputs inverts encodeInputs for all 512 inputs", () => {
  for (let value = 0; value < 512; value++) {
    const bits = bitsOf(value, 9);
    assert.deepEqual(encodeInputs(describeInputs(bits)), bits, `input ${value}`);
  }
  assert.throws(() => describeInputs([0, 1]), /9 bits/i);
});
