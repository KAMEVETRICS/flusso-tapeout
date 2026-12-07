import type { RuleLimits } from "./circuit/rule";

// What makes a claim time-sensitive. The models that write, list, repair and check claims are all
// told this, so they mean the same thing.
export const CHANGING_DETAIL = "a detail that is likely to change: a price, fee, rate, discount, limit, live count, market figure, ranking, limited offer or upcoming date";

// The customer's restrictions, plus the publisher's limit on time-sensitive claims. REPAIR takes out
// the claims over it, which can leave a post with little to say, so the writer keeps to it.
export function withTimeSensitiveLimit(restrictions: string, limits: RuleLimits): string {
  const max = limits.maxTimeSensitive;
  if (max === "any") return restrictions;
  const limit = "Use " + (max === 0 ? "no" : "at most " + max) + " time-sensitive claim" + (max === 1 ? "" : "s") + " in the whole campaign. A claim is time-sensitive when it gives " +
    CHANGING_DETAIL + ". Facts about how the product works are not time-sensitive: use them. In place of a time-sensitive detail, say where readers can find the current one." +
    (max === 0 ? "" : max === 1 ? " Spend it on the most useful figure." : " Spend them on the most useful figures.");
  return [restrictions.trim(), limit].filter(Boolean).join("\n");
}

// What the writer is told about the publisher's rule, after the customer's own restrictions. The
// checks enforce the rule anyway, but claims they strip out can leave a post with little to say.
export function writingRules(restrictions: string, limits: RuleLimits): string {
  const primary = limits.requirePrimary
    ? "Every factual claim needs a primary source: one whose authority is first-party or user-supplied, or whose sourceType is primary-doc. Leave out facts that only other sources give."
    : "";
  return [withTimeSensitiveLimit(restrictions, limits), primary].filter(Boolean).join("\n");
}
