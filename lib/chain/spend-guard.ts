// A daily cap on the operator wallet's OKB spending (value sent plus gas). BEM fees are separate:
// onboarding checks the BEM balance before it starts (docs/tapeout-step-notes.md).

export class SpendCapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpendCapError";
  }
}

export type SpendGuard = {
  // Throws SpendCapError when spending `weiValue` now would take today's total over the cap.
  reserve(weiValue: bigint): Promise<void>;
  // Adds what a sent transaction actually cost.
  record(weiSpent: bigint): Promise<void>;
};

export function createSpendGuard(deps: { capWei: bigint; spentToday(): Promise<bigint>; add(wei: bigint): Promise<void> }): SpendGuard {
  return {
    async reserve(weiValue) {
      const spent = await deps.spentToday();
      if (spent + weiValue > deps.capWei) {
        throw new SpendCapError(`the operator's OKB spend today is ${spent} wei; another ${weiValue} wei would pass the daily cap of ${deps.capWei} wei`);
      }
    },
    async record(weiSpent) {
      await deps.add(weiSpent);
    }
  };
}
