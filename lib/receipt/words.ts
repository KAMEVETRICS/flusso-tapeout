// How a check reads in plain words, shared by the receipt page and the campaign timeline.
import type { CheckMeasurements, Decision } from "../circuit/encoding";

const plural = (count: number, one: string, many = one + "s") => count + " " + (count === 1 ? one : many);

export function measurementWords(m: CheckMeasurements): string {
  return [
    plural(m.unsupported, "unsupported claim"),
    plural(m.conflicts, "claim with conflicting evidence", "claims with conflicting evidence"),
    plural(m.timeSensitive, "time-sensitive claim"),
    m.missingPrimary ? "a claim rests only on secondary sources" : "no claim rests only on secondary sources",
    m.stale ? "a cited source is stale" : "no cited source is stale",
    m.agentMissing ? "the evidence agent's plan is missing" : "the evidence agent's plan is present"
  ].join("; ");
}

export const DECISION_LABELS: Record<Decision, string> = {
  PUBLISH: "PUBLISH: the campaign passed the rule.",
  REPAIR: "REPAIR: the campaign failed; Flusso repaired what failed and checked again.",
  STRIP: "STRIP: the campaign failed again; Flusso removed what still failed and checked again.",
  HOLD: "HOLD: the campaign was held."
};

// X Layer's explorer, for transaction links. The path is to be confirmed before launch (Task 28).
export const EXPLORER_TX_URL = "https://www.oklink.com/xlayer/tx/";
