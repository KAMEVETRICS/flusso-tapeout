// What the rule editor's Save button says and does (components/publishers/limits-editor.tsx).
import type { RuleLimits } from "../circuit/rule";

type SavedRule = { limits: RuleLimits; pendingRule: unknown };

// Compares values only: the database returns the keys in another order.
export function sameLimits(a: RuleLimits, b: RuleLimits): boolean {
  return JSON.stringify(a) === JSON.stringify({ ...a, ...b });
}

// Nothing to save. A change already taped out can still be saved again, to sign it.
export function ruleIsSaved(limits: RuleLimits, publisher: SavedRule): boolean {
  return sameLimits(limits, publisher.limits) && !publisher.pendingRule;
}

export function saveLabel({ busy, saved, onChain }: { busy: boolean; saved: boolean; onChain: boolean }): string {
  if (busy) return "Working…";
  if (saved) return "Saved";
  return onChain ? "Save and sign" : "Save";
}

export function suggestionMessage(limits: RuleLimits, publisher: SavedRule): string {
  return ruleIsSaved(limits, publisher)
    ? "These limits match the rule you already have, so there is nothing to save."
    : "Suggested limits filled in. Check them, then save.";
}
