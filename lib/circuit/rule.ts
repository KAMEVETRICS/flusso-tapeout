// A publisher's rule: its limits (front half) plus the autonomous loop with four latches (back half),
// as specified in docs/superpowers/specs/2026-11-25-tapeout-receipts-design.md §6.4. The same rule
// exists twice: as a plain reference model, and as a NAND/LATCH netlist that is taped out on X Layer.
// Tests check the two agree on every input and state for all 512 combinations of limits.
import { z } from "zod";
import { N_IN, decodeOutputs, describeInputs, encodeInputs, type CheckMeasurements, type CircuitOutput } from "./encoding";
import { Builder } from "./netlist";

export type Max = 0 | 1 | 2 | "any";
export type RuleLimits = {
  maxUnsupported: Max;
  maxConflicts: Max;
  maxTimeSensitive: Max;
  requirePrimary: boolean;
  allowStale: boolean;
  requireAgent: boolean;
};

const MaxSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal("any")]);
export const RuleLimitsSchema: z.ZodType<RuleLimits> = z.object({
  maxUnsupported: MaxSchema,
  maxConflicts: MaxSchema,
  maxTimeSensitive: MaxSchema,
  requirePrimary: z.boolean(),
  allowStale: z.boolean(),
  requireAgent: z.boolean()
}).strict();

// Presets (the plan's calls; the user can change them). Strict has no cap on time-sensitive claims:
// they still need a source and are labelled on the receipt, and a cap of one left posts thin.
export const PRESETS: { strict: RuleLimits; balanced: RuleLimits } = {
  strict: { maxUnsupported: 0, maxConflicts: 0, maxTimeSensitive: "any", requirePrimary: true, allowStale: false, requireAgent: true },
  balanced: { maxUnsupported: 0, maxConflicts: 0, maxTimeSensitive: "any", requirePrimary: false, allowStale: true, requireAgent: false }
};

const MAXES: Max[] = [0, 1, 2, "any"];
const BOOLS = [false, true];

export function allLimits(): RuleLimits[] {
  const out: RuleLimits[] = [];
  for (const maxUnsupported of MAXES) for (const maxConflicts of MAXES) for (const maxTimeSensitive of MAXES)
    for (const requirePrimary of BOOLS) for (const allowStale of BOOLS) for (const requireAgent of BOOLS)
      out.push({ maxUnsupported, maxConflicts, maxTimeSensitive, requirePrimary, allowStale, requireAgent });
  return out;
}

export function canonicalLimits(limits: RuleLimits): string {
  const l = RuleLimitsSchema.parse(limits);
  return JSON.stringify({
    maxUnsupported: l.maxUnsupported,
    maxConflicts: l.maxConflicts,
    maxTimeSensitive: l.maxTimeSensitive,
    requirePrimary: l.requirePrimary,
    allowStale: l.allowStale,
    requireAgent: l.requireAgent
  });
}

const exceeds = (count: number, max: Max) => max !== "any" && count > max;

// The reference model: spec §6.4, written as plainly as possible.
export function referenceStep(limits: RuleLimits, inputBits: number[], stateBits: number[]): { outputBits: number[]; nextStateBits: number[] } {
  if (stateBits.length !== 4) throw new RangeError(`the rule has 4 latches; got ${stateBits.length} state bits`);
  const m = describeInputs(inputBits);
  const failClaims = exceeds(m.unsupported, limits.maxUnsupported) || exceeds(m.conflicts, limits.maxConflicts) || exceeds(m.timeSensitive, limits.maxTimeSensitive);
  const failSources = (limits.requirePrimary && m.missingPrimary) || (!limits.allowStale && m.stale);
  const failAgent = limits.requireAgent && m.agentMissing;
  const fail = failClaims || failSources || failAgent;
  const [latchA, latchB, latchC, latchL] = stateBits.map((bit) => bit === 1);

  const hold = latchL || (fail && latchC);
  const publish = !fail && !latchL;
  const strip = fail && latchB && !latchC && !latchL;
  const repair = fail && !latchB && !latchC && !latchL;
  const next = [fail, fail && latchA, fail && latchB, hold];

  const bit = (value: boolean) => (value ? 1 : 0);
  return {
    outputBits: [publish, repair, strip, hold, failClaims, failSources, failAgent].map(bit),
    nextStateBits: next.map(bit)
  };
}

// Which limits these measurements break, worked out in code without using a check.
export function ruleFailures(limits: RuleLimits, measurements: CheckMeasurements): Pick<CircuitOutput, "failClaims" | "failSources" | "failAgent"> {
  const { failClaims, failSources, failAgent } = decodeOutputs(referenceStep(limits, encodeInputs(measurements), [0, 0, 0, 0]).outputBits);
  return { failClaims, failSources, failAgent };
}

// Signals 0 and 1 are the constants 0 and 1. These helpers fold constants so fixed limits cost no gates.
const ZERO = 0;
const ONE = 1;

class Gates {
  readonly b: Builder;
  constructor(b: Builder) { this.b = b; }
  not(a: number) { return a === ZERO ? ONE : a === ONE ? ZERO : this.b.not(a); }
  and(a: number, c: number) {
    if (a === ZERO || c === ZERO) return ZERO;
    if (a === ONE) return c;
    if (c === ONE || a === c) return a;
    return this.b.and(a, c);
  }
  or(a: number, c: number) {
    if (a === ONE || c === ONE) return ONE;
    if (a === ZERO) return c;
    if (c === ZERO || a === c) return a;
    return this.b.or(a, c);
  }
  anyOf(signals: number[]) { return signals.reduce((acc, s) => this.or(acc, s), ZERO); }
}

export function buildRuleNetlist(limits: RuleLimits): { netlist: Uint8Array; nNand: number; nLatch: number } {
  const l = RuleLimitsSchema.parse(limits);
  const b = new Builder(N_IN);
  const g = new Gates(b);
  const input = (i: number) => b.input(i);

  // Latches first, in state-bit order A, B, C, L (the k-th LATCH element is state bit k on X Layer).
  const latchA = b.latch(), latchB = b.latch(), latchC = b.latch(), latchL = b.latch();

  // A 2-bit count (low, high) above a fixed limit.
  const countFails = (low: number, high: number, max: Max) =>
    max === 0 ? g.or(low, high) : max === 1 ? high : max === 2 ? g.and(low, high) : ZERO;

  const failClaims = g.anyOf([
    countFails(input(0), input(1), l.maxUnsupported),
    countFails(input(2), input(3), l.maxConflicts),
    countFails(input(4), input(5), l.maxTimeSensitive)
  ]);
  const failSources = g.anyOf([l.requirePrimary ? input(6) : ZERO, l.allowStale ? ZERO : input(7)]);
  const failAgent = l.requireAgent ? input(8) : ZERO;
  const fail = g.anyOf([failClaims, failSources, failAgent]);

  const notFail = g.not(fail), notB = g.not(latchB.out), notC = g.not(latchC.out), notL = g.not(latchL.out);
  const openAndNotC = g.and(notC, notL);
  const hold = g.or(latchL.out, g.and(fail, latchC.out));
  const publish = g.and(notFail, notL);
  const strip = g.and(g.and(fail, latchB.out), openAndNotC);
  const repair = g.and(g.and(fail, notB), openAndNotC);

  latchA.connect(fail);
  latchB.connect(g.and(fail, latchA.out));
  latchC.connect(g.and(fail, latchB.out));
  latchL.connect(hold);

  b.finish([publish, repair, strip, hold, failClaims, failSources, failAgent]);
  return { netlist: b.encode(), nNand: b.nNand, nLatch: b.nLatch };
}
