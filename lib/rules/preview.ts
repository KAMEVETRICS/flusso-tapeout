// What a set of limits does on a campaign's first check: every one of the 512 possible inputs, from
// the zero state, through the reference model the rule circuits are tested against.
import { N_IN, N_STATE } from "../circuit/encoding";
import { referenceStep, type RuleLimits } from "../circuit/rule";

export type LimitsPreview = { passes: number; fails: number; failReasons: { claims: number; sources: number; agent: number } };

export function previewLimits(limits: RuleLimits): LimitsPreview {
  const preview: LimitsPreview = { passes: 0, fails: 0, failReasons: { claims: 0, sources: 0, agent: 0 } };
  const zero = new Array(N_STATE).fill(0);
  for (let input = 0; input < 1 << N_IN; input += 1) {
    const bits = Array.from({ length: N_IN }, (_, k) => (input >> k) & 1);
    const { outputBits } = referenceStep(limits, bits, zero);
    if (outputBits[0]) preview.passes += 1;
    else preview.fails += 1;
    if (outputBits[4]) preview.failReasons.claims += 1;
    if (outputBits[5]) preview.failReasons.sources += 1;
    if (outputBits[6]) preview.failReasons.agent += 1;
  }
  return preview;
}
