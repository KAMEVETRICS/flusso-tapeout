// The rules and input sequences the fork test replays through TapeOut's real step()
// (chain/test/rules-equivalence.fork.test.js), with what the simulator gives at each step. The spec
// asks for real step() to match the simulator for a sample of rules; constant-folded rules (Balanced,
// all "any") are among them because their netlists differ most from Strict's.
import { N_IN, N_OUT, N_STATE } from "./encoding";
import { packBits, stepNetlist, toHex } from "./netlist";
import { buildRuleNetlist, canonicalLimits, PRESETS, type RuleLimits } from "./rule";

export const FORK_RULES: Record<string, RuleLimits> = {
  ...PRESETS,
  anyAll: { maxUnsupported: "any", maxConflicts: "any", maxTimeSensitive: "any", requirePrimary: false, allowStale: true, requireAgent: false },
  mixed: { maxUnsupported: 1, maxConflicts: 2, maxTimeSensitive: 0, requirePrimary: true, allowStale: false, requireAgent: false }
};

export type ForkStep = { input: string; state: string; output: string; next: string };
export type RuleFixture = { limits: string; netlistHex: string; nNand: number; nLatch: number };

// A fixed pseudo-random sequence, so the fixtures are the same on every run.
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return s / 2 ** 31;
  };
}

function sequences(): number[][][] {
  const random = seeded(196);
  const zeros = new Array(N_IN).fill(0);
  const ones = new Array(N_IN).fill(1);
  const randomInput = () => Array.from({ length: N_IN }, () => (random() < 0.3 ? 1 : 0));
  return [
    [zeros, zeros, zeros, zeros],
    [ones, ones, ones, ones],
    [ones, ones, ones, zeros],
    ...Array.from({ length: 15 }, () => Array.from({ length: 4 }, randomInput))
  ];
}

export function forkFixtures(): { rules: Record<string, RuleFixture>; cases: Record<string, ForkStep[][]> } {
  const rules: Record<string, RuleFixture> = {};
  const cases: Record<string, ForkStep[][]> = {};
  for (const [name, limits] of Object.entries(FORK_RULES)) {
    const { netlist, nNand, nLatch } = buildRuleNetlist(limits);
    rules[name] = { limits: canonicalLimits(limits), netlistHex: toHex(netlist), nNand, nLatch };
    cases[name] = sequences().map((inputs) => {
      let state = new Array(N_STATE).fill(0);
      return inputs.map((input) => {
        const { outputBits, nextStateBits } = stepNetlist(netlist, N_IN, N_OUT, input, state);
        const step = { input: toHex(packBits(input)), state: toHex(packBits(state)), output: toHex(packBits(outputBits)), next: toHex(packBits(nextStateBits)) };
        state = nextStateBits;
        return step;
      });
    });
  }
  return { rules, cases };
}
