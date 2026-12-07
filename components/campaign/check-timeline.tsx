"use client";

import type { CheckMeasurements, Decision } from "@/lib/circuit/encoding";
import { DECISION_LABELS, EXPLORER_TX_URL, measurementWords } from "@/lib/receipt/words";

export type CheckView = {
  attempt: number;
  measurements: CheckMeasurements;
  inputBits: number[];
  output: { decision: Decision; failClaims: boolean; failSources: boolean; failAgent: boolean };
  txHash: string;
  action: string | null;
};

// Each check as the circuit saw it: the inputs in words and as bits, the decision, and what Flusso did.
export function CheckTimeline({ checks, running }: { checks: CheckView[]; running: boolean }) {
  if (!checks.length) {
    return <p className="muted">{running ? "The first check on X Layer starts once the campaign is written and verified." : "No checks yet."}</p>;
  }
  return (
    <ol className="check-timeline">
      {checks.map((check) => (
        <li key={check.attempt} className={"check-step decision-" + check.output.decision.toLowerCase()}>
          <div className="check-head">
            <strong>Check {check.attempt}</strong>
            <span className="pill">{check.output.decision}</span>
          </div>
          <p>{DECISION_LABELS[check.output.decision]}</p>
          <p className="muted">Inputs: {measurementWords(check.measurements)}.</p>
          <p className="muted">Bits 0 to 8: <span className="mono">{check.inputBits.join("")}</span> · <a href={EXPLORER_TX_URL + check.txHash} target="_blank" rel="noopener noreferrer" className="mono" title={check.txHash}>{check.txHash.slice(0, 10)}…</a></p>
          {check.action ? <p>Then: {check.action}</p> : check.output.decision === "REPAIR" || check.output.decision === "STRIP" ? <p className="muted">Flusso is acting on this check…</p> : null}
        </li>
      ))}
    </ol>
  );
}
