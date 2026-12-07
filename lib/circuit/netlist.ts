// Netlist builder, encoder and simulator in TapeOut's on-chain format, with latches.
// Ported from ../opengate/circuit/netlist.mjs and extended for stateful circuits, following
// docs/tapeout-step-notes.md (checked on a fork of X Layer).
//
// Signals: 0 = constant 0, 1 = constant 1, 2..2+nIn-1 = inputs, then every element (NAND or LATCH)
// appends one signal, in order. A circuit's outputs are its LAST nOut signals.
// A LATCH's signal is its stored bit; its `d` may point at any signal, including a later one, and is
// sampled after the whole netlist has been evaluated. The k-th LATCH element is state bit k.
// Bits are packed little-endian: bit k -> byte k>>3, bit k&7 (the order eval()/step() use on-chain).

export const OP = { NAND: 0, LATCH: 1 } as const;

export type NandElement = { op: typeof OP.NAND; a: number; b: number; out: number };
export type LatchElement = { op: typeof OP.LATCH; d: number; out: number };
export type Element = NandElement | LatchElement;

const UNCONNECTED = -1;
const MAX_U24 = 0xffffff;

export class Builder {
  readonly nIn: number;
  private readonly elements: Element[] = [];
  private next: number;

  constructor(nIn: number) {
    if (!Number.isInteger(nIn) || nIn < 0) throw new RangeError("nIn must be a non-negative integer");
    this.nIn = nIn;
    this.next = 2 + nIn;
  }

  input(i: number): number {
    if (!Number.isInteger(i) || i < 0 || i >= this.nIn) throw new RangeError(`input ${i} out of range`);
    return 2 + i;
  }

  nand(a: number, b: number): number {
    this.checkSignal(a);
    this.checkSignal(b);
    const out = this.next++;
    this.elements.push({ op: OP.NAND, a, b, out });
    return out;
  }

  not(a: number): number { return this.nand(a, a); }
  and(a: number, b: number): number { return this.not(this.nand(a, b)); }
  or(a: number, b: number): number { return this.nand(this.not(a), this.not(b)); }
  xor(a: number, b: number): number {
    const t = this.nand(a, b);
    return this.nand(this.nand(a, t), this.nand(b, t));
  }

  // A latch whose output is its stored bit. Connect its input later, to any signal (forward references allowed).
  latch(): { out: number; connect(d: number): void } {
    const element: LatchElement = { op: OP.LATCH, d: UNCONNECTED, out: this.next++ };
    this.elements.push(element);
    return {
      out: element.out,
      connect: (d: number) => {
        if (!Number.isInteger(d) || d < 0) throw new RangeError(`latch input ${d} is not a signal`);
        element.d = d;
      }
    };
  }

  // Make `outputs` the final signals, in order. Unless they already are, invert every output and
  // then invert those again, so the last outputs.length signals are exactly the outputs in order.
  // (Copying each output with NOT NOT in turn would interleave the copies.)
  finish(outputs: number[]): number[] {
    const tail = this.elements.slice(-outputs.length).map((element) => element.out);
    const alreadyLast = outputs.length > 0 && tail.length === outputs.length && tail.every((signal, i) => signal === outputs[i]);
    if (alreadyLast) return [...outputs];
    const inverted = outputs.map((signal) => this.not(signal));
    return inverted.map((signal) => this.not(signal));
  }

  encode(): Uint8Array {
    const bytes: number[] = [];
    const u24 = (value: number) => bytes.push((value >>> 16) & 255, (value >>> 8) & 255, value & 255);
    for (const element of this.elements) {
      if (element.op === OP.NAND) {
        bytes.push(OP.NAND);
        u24(element.a);
        u24(element.b);
      } else {
        if (element.d === UNCONNECTED) throw new Error(`latch at signal ${element.out} was never connected`);
        if (element.d >= this.next) throw new RangeError(`latch at signal ${element.out} points at signal ${element.d}, which does not exist`);
        bytes.push(OP.LATCH);
        u24(element.d);
      }
    }
    return Uint8Array.from(bytes);
  }

  get nNand(): number { return this.elements.filter((element) => element.op === OP.NAND).length; }
  get nLatch(): number { return this.elements.filter((element) => element.op === OP.LATCH).length; }

  private checkSignal(signal: number) {
    if (!Number.isInteger(signal) || signal < 0 || signal >= this.next) throw new RangeError(`signal ${signal} does not exist yet`);
    if (signal > MAX_U24) throw new RangeError(`signal ${signal} does not fit in 24 bits`);
  }
}

export function decodeNetlist(netlist: Uint8Array, nIn: number): { elements: Element[]; nSignals: number } {
  const elements: Element[] = [];
  let i = 0;
  let next = 2 + nIn;
  const u24 = () => {
    // Never read past the end: a truncated instruction must fail, not decode as zeros.
    if (i + 3 > netlist.length) throw new Error(`truncated netlist: an operand needs bytes ${i}..${i + 2} of ${netlist.length}`);
    const value = (netlist[i] << 16) | (netlist[i + 1] << 8) | netlist[i + 2];
    i += 3;
    return value;
  };
  while (i < netlist.length) {
    const op = netlist[i++];
    if (op === OP.NAND) elements.push({ op: OP.NAND, a: u24(), b: u24(), out: next++ });
    else if (op === OP.LATCH) elements.push({ op: OP.LATCH, d: u24(), out: next++ });
    else throw new Error(`unsupported opcode ${op} at byte ${i - 1}`);
  }
  return { elements, nSignals: next };
}

// Decoding is the expensive part of a step, and callers step the same netlist many times (the
// exhaustive rule tests run millions of steps). Cache by array identity; netlists are never mutated.
const decoded = new WeakMap<Uint8Array, { nIn: number; elements: Element[]; nSignals: number; latches: LatchElement[] }>();

function decodeCached(netlist: Uint8Array, nIn: number) {
  const hit = decoded.get(netlist);
  if (hit && hit.nIn === nIn) return hit;
  const { elements, nSignals } = decodeNetlist(netlist, nIn);
  const entry = { nIn, elements, nSignals, latches: elements.filter((element): element is LatchElement => element.op === OP.LATCH) };
  decoded.set(netlist, entry);
  return entry;
}

// One clock step, as TapeOut's step(): latches read their stored bits, every NAND is evaluated in
// order, then each latch stores the value of its d signal.
export function stepNetlist(
  netlist: Uint8Array,
  nIn: number,
  nOut: number,
  inputBits: number[],
  stateBits: number[]
): { outputBits: number[]; nextStateBits: number[] } {
  const { elements, nSignals, latches } = decodeCached(netlist, nIn);
  if (inputBits.length !== nIn) throw new RangeError(`input has ${inputBits.length} bits; the circuit has ${nIn} inputs`);
  if (stateBits.length !== latches.length) throw new RangeError(`state has ${stateBits.length} bits; the circuit has ${latches.length} latches`);
  if (nOut < 0 || nOut > nSignals - 2 - nIn) throw new RangeError(`nOut ${nOut} exceeds the circuit's ${nSignals - 2 - nIn} element signals`);

  const s = new Uint8Array(nSignals);
  s[1] = 1;
  inputBits.forEach((bit, k) => { s[2 + k] = bit ? 1 : 0; });
  latches.forEach((latch, k) => { s[latch.out] = stateBits[k] ? 1 : 0; });
  for (const element of elements) {
    if (element.op === OP.NAND) {
      if (element.a >= nSignals || element.b >= nSignals) throw new RangeError(`NAND at signal ${element.out} reads a signal that does not exist`);
      s[element.out] = 1 - (s[element.a] & s[element.b]);
    }
  }
  const nextStateBits = latches.map((latch) => {
    if (latch.d >= nSignals) throw new RangeError(`latch at signal ${latch.out} points at signal ${latch.d}, which does not exist`);
    return s[latch.d];
  });
  return { outputBits: Array.from(s.subarray(nSignals - nOut)), nextStateBits };
}

export function packBits(bits: number[]): Uint8Array {
  const out = new Uint8Array(Math.max(1, Math.ceil(bits.length / 8)));
  bits.forEach((bit, k) => { if (bit) out[k >> 3] |= 1 << (k & 7); });
  return out;
}

export function unpackBits(bytes: Uint8Array, n: number): number[] {
  return Array.from({ length: n }, (_, k) => ((bytes[k >> 3] ?? 0) >> (k & 7)) & 1);
}

export function toHex(bytes: Uint8Array): `0x${string}` {
  let hex = "0x";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex as `0x${string}`;
}

export function fromHex(hex: string): Uint8Array {
  const body = hex.replace(/^0x/, "");
  if (body.length % 2 || /[^0-9a-fA-F]/.test(body)) throw new Error("invalid hex");
  const out = new Uint8Array(body.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(body.slice(i * 2, i * 2 + 2), 16);
  return out;
}
