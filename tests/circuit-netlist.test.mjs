import assert from "node:assert/strict";
import test from "node:test";
import { Builder, OP, decodeNetlist, fromHex, packBits, stepNetlist, toHex, unpackBits } from "../lib/circuit/netlist.ts";

test("half adder matches its truth table", () => {
  const b = new Builder(2);
  const a = b.input(0), c = b.input(1);
  const sum = b.xor(a, c), carry = b.and(a, c);
  b.finish([sum, carry]);
  const net = b.encode();
  for (const [x, y] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
    const { outputBits } = stepNetlist(net, 2, 2, [x, y], []);
    assert.deepEqual(outputBits, [x ^ y, x & y], `inputs ${x}${y}`);
  }
});

test("encode then decode keeps every element", () => {
  const b = new Builder(1);
  const L = b.latch();
  const n = b.nand(L.out, b.input(0));
  L.connect(n);
  b.finish([n]);
  const { elements, nSignals } = decodeNetlist(b.encode(), 1);
  assert.deepEqual(elements, [
    { op: OP.LATCH, d: 4, out: 3 },
    { op: OP.NAND, a: 3, b: 2, out: 4 }
  ]);
  assert.equal(nSignals, 5);
});

test("encode throws when a latch was never connected", () => {
  const b = new Builder(1);
  b.latch();
  b.finish([b.not(b.input(0))]);
  assert.throws(() => b.encode(), /latch .* never connected/i);
});

test("latch output reads the stored bit, not the new one", () => {
  // L.d = input; output = buffer(L.out). A step with input 1 from state 0 outputs the OLD bit 0.
  const b = new Builder(1);
  const L = b.latch();
  L.connect(b.input(0));
  b.finish([b.not(b.not(L.out))]);
  const net = b.encode();
  assert.deepEqual(stepNetlist(net, 1, 1, [1], [0]), { outputBits: [0], nextStateBits: [1] });
  assert.deepEqual(stepNetlist(net, 1, 1, [0], [1]), { outputBits: [1], nextStateBits: [0] });
});

test("toggle latch: inputs 1,1,0,1 give states 1,0,0,1", () => {
  const b = new Builder(1); const L = b.latch(); const out = b.xor(L.out, b.input(0)); L.connect(out); b.finish([out]);
  const net = b.encode(); let state = [0]; const seen = [];
  for (const i of [1, 1, 0, 1]) { state = stepNetlist(net, 1, 1, [i], state).nextStateBits; seen.push(state[0]); }
  assert.deepEqual(seen, [1, 0, 0, 1]);
});

test("matches the fork: L0.d = input, L1.d = NOT input, outputs fixed at [0,0,1]", () => {
  // docs/tapeout-step-notes.md, spike-latch2 test A: step(state 0x00, input 1) -> (0x01, 0x04); then input 0 -> (0x02, 0x04).
  const b = new Builder(1);
  const L0 = b.latch(), L1 = b.latch();
  L0.connect(b.input(0));
  L1.connect(b.not(b.input(0)));
  b.finish([b.nand(1, 1), b.nand(1, 1), b.nand(0, 0)]);
  const net = b.encode();
  const s1 = stepNetlist(net, 1, 3, [1], [0, 0]);
  assert.equal(toHex(packBits(s1.nextStateBits)), "0x01");
  assert.equal(toHex(packBits(s1.outputBits)), "0x04");
  const s2 = stepNetlist(net, 1, 3, [0], s1.nextStateBits);
  assert.equal(toHex(packBits(s2.nextStateBits)), "0x02");
});

test("finish re-emits outputs so they are the last signals", () => {
  const b = new Builder(2);
  const a = b.and(b.input(0), b.input(1));
  const o = b.or(b.input(0), b.input(1));
  const outs = b.finish([a, o]); // a is not last, so both get buffered in order
  const { nSignals } = decodeNetlist(b.encode(), 2);
  assert.deepEqual(outs, [nSignals - 2, nSignals - 1]);
  assert.deepEqual(stepNetlist(b.encode(), 2, 2, [1, 0], []).outputBits, [0, 1]);
});

test("packBits and unpackBits are little-endian per byte and round-trip", () => {
  assert.equal(toHex(packBits([1, 0, 0, 0, 0, 0, 0, 0, 1])), "0x0101");
  assert.deepEqual(unpackBits(fromHex("0x0101"), 9), [1, 0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(unpackBits(packBits([0, 1, 1]), 3), [0, 1, 1]);
});

test("stepNetlist rejects a state with the wrong number of bits", () => {
  const b = new Builder(1); const L = b.latch(); L.connect(b.input(0)); b.finish([b.not(L.out)]);
  assert.throws(() => stepNetlist(b.encode(), 1, 1, [1], []), /state/i);
});

test("decodeNetlist rejects a truncated instruction", () => {
  assert.throws(() => decodeNetlist(fromHex("0x0000000300"), 1), /truncated/i);
});
