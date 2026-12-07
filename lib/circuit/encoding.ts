// Check input version 1: how a campaign's measurements become the rule circuit's 9 input bits, and
// how its 7 output bits read back as a decision. Fixed once shipped (docs/check-inputs-v1.md).

export const CHECK_INPUT_VERSION = 1;
export const N_IN = 9;
export const N_OUT = 7;
export const N_STATE = 4;

export type CheckMeasurements = {
  unsupported: number;
  conflicts: number;
  timeSensitive: number;
  missingPrimary: boolean;
  stale: boolean;
  agentMissing: boolean;
};

export type Decision = "PUBLISH" | "REPAIR" | "STRIP" | "HOLD";
export type CircuitOutput = { decision: Decision; failClaims: boolean; failSources: boolean; failAgent: boolean };

// Output bit positions, in order: PUBLISH, REPAIR, STRIP, HOLD.
const DECISIONS: Decision[] = ["PUBLISH", "REPAIR", "STRIP", "HOLD"];

function saturatedCount(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`${name} count must be a whole number of at least 0, got ${value}`);
  return Math.min(value, 3);
}

// Two bits, least significant first.
const twoBits = (value: number) => [value & 1, (value >> 1) & 1];

export function encodeInputs(m: CheckMeasurements): number[] {
  return [
    ...twoBits(saturatedCount("unsupported", m.unsupported)),
    ...twoBits(saturatedCount("conflicts", m.conflicts)),
    ...twoBits(saturatedCount("time-sensitive", m.timeSensitive)),
    m.missingPrimary ? 1 : 0,
    m.stale ? 1 : 0,
    m.agentMissing ? 1 : 0
  ];
}

export function describeInputs(bits: number[]): CheckMeasurements {
  if (bits.length !== N_IN) throw new RangeError(`check inputs have ${N_IN} bits, got ${bits.length}`);
  const b = bits.map((bit) => (bit ? 1 : 0));
  return {
    unsupported: b[0] + 2 * b[1],
    conflicts: b[2] + 2 * b[3],
    timeSensitive: b[4] + 2 * b[5],
    missingPrimary: b[6] === 1,
    stale: b[7] === 1,
    agentMissing: b[8] === 1
  };
}

export function decodeOutputs(bits: number[]): CircuitOutput {
  if (bits.length !== N_OUT) throw new RangeError(`circuit outputs have ${N_OUT} bits, got ${bits.length}`);
  const set = DECISIONS.filter((_, k) => bits[k]);
  if (set.length !== 1) throw new Error(`the circuit must set exactly one decision bit, got ${set.length ? set.join(" and ") : "none"}`);
  return { decision: set[0], failClaims: bits[4] === 1, failSources: bits[5] === 1, failAgent: bits[6] === 1 };
}
