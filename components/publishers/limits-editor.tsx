"use client";

import { useEffect, useState } from "react";
import type { TypedDataDefinition } from "viem";
import { PRESETS, type Max, type RuleLimits } from "@/lib/circuit/rule";
import { api, errorText } from "@/lib/client/api";
import { ruleIsSaved, sameLimits, saveLabel, suggestionMessage } from "@/lib/client/rule-editor";
import { signTypedDataFromServer } from "@/lib/client/wallet";
import type { PublisherView } from "./publisher-list";

type Preview = { passes: number; fails: number; failReasons: { claims: number; sources: number; agent: number } };
type SaveResult = { pendingRule: null | { circuitId: string; deadline: string; typedData: TypedDataDefinition } };

const MAX_OPTIONS: Array<{ value: Max; label: string }> = [
  { value: 0, label: "none" },
  { value: 1, label: "at most 1" },
  { value: 2, label: "at most 2" },
  { value: "any", label: "any number" }
];

// The publisher's rule: limits on a fixed template, compiled into its circuit on X Layer. Once the
// publisher is on X Layer, a change is taped out as a new circuit and signed by the authority wallet.
export function LimitsEditor({ publisher, canSetRules, onSaved }: { publisher: PublisherView; canSetRules: boolean; onSaved(): void }) {
  const [limits, setLimits] = useState<RuleLimits>(publisher.limits);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [english, setEnglish] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => setLimits(publisher.limits), [publisher.id, publisher.limits]);

  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      api<Preview>("/api/rules/preview", { body: { limits } })
        .then((result) => { if (current) setPreview(result); })
        .catch((failure) => { if (current) setMessage(errorText(failure)); });
    }, 200);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [limits]);

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setMessage("");
    try {
      await action();
    } catch (failure) {
      setMessage(errorText(failure));
    } finally {
      setBusy("");
    }
  }

  const fromEnglish = () => run("english", async () => {
    const result = await api<{ limits: RuleLimits; preview: Preview }>("/api/rules/from-english", { body: { text: english } });
    setLimits(result.limits);
    setPreview(result.preview);
    setMessage(suggestionMessage(result.limits, publisher));
  });

  const save = () => run("save", async () => {
    const { pendingRule } = await api<SaveResult>(`/api/publishers/${publisher.id}/rule`, { method: "PUT", body: { limits } });
    if (!pendingRule) {
      setMessage("Saved.");
      onSaved();
      return;
    }
    setMessage(`Rule circuit #${pendingRule.circuitId} is taped out. Sign the change with the authority wallet to put it in force.`);
    const { signature } = await signTypedDataFromServer(pendingRule.typedData, publisher.authorityWallet);
    await api(`/api/publishers/${publisher.id}/rule`, { body: { circuitId: pendingRule.circuitId, deadline: pendingRule.deadline, signature } });
    setMessage(`Rule circuit #${pendingRule.circuitId} is now in force for new campaigns.`);
    onSaved();
  });

  const setMax = (key: "maxUnsupported" | "maxConflicts" | "maxTimeSensitive", value: string) =>
    setLimits({ ...limits, [key]: value === "any" ? "any" : Number(value) as 0 | 1 | 2 });
  const disabled = !canSetRules || Boolean(publisher.withdrawnAt) || Boolean(busy);
  const saved = ruleIsSaved(limits, publisher);

  return (
    <section className="card account-card">
      <h2>Rule</h2>
      <p className="muted">Every check of a campaign runs these limits through {publisher.name}&apos;s circuit on X Layer. Fail twice and Flusso repairs; a third time, it strips failing claims; a fourth, the campaign holds and the fee is refunded.</p>
      <div className="btn-group">
        <button className={sameLimits(limits, PRESETS.strict) ? "btn btn-primary" : "btn btn-outline"} onClick={() => setLimits(PRESETS.strict)} disabled={disabled}>Strict</button>
        <button className={sameLimits(limits, PRESETS.balanced) ? "btn btn-primary" : "btn btn-outline"} onClick={() => setLimits(PRESETS.balanced)} disabled={disabled}>Balanced</button>
      </div>
      <div className="limits-grid">
        {([["maxUnsupported", "Unsupported claims"], ["maxConflicts", "Claims with conflicting evidence"], ["maxTimeSensitive", "Time-sensitive claims"]] as const).map(([key, label]) => (
          <label key={key}>
            <span>{label}</span>
            <select value={String(limits[key])} onChange={(event) => setMax(key, event.target.value)} disabled={disabled}>
              {MAX_OPTIONS.map((option) => <option key={String(option.value)} value={String(option.value)}>{option.label}</option>)}
            </select>
          </label>
        ))}
        <label className="check"><input type="checkbox" checked={limits.requirePrimary} onChange={(event) => setLimits({ ...limits, requirePrimary: event.target.checked })} disabled={disabled} /> Every claim needs a primary source</label>
        <label className="check"><input type="checkbox" checked={!limits.allowStale} onChange={(event) => setLimits({ ...limits, allowStale: !event.target.checked })} disabled={disabled} /> Sources must be fresh (fetched within {publisher.staleDays} days)</label>
        <label className="check"><input type="checkbox" checked={limits.requireAgent} onChange={(event) => setLimits({ ...limits, requireAgent: event.target.checked })} disabled={disabled} /> The evidence agent&apos;s plan is required</label>
      </div>
      <div className="english-box">
        <label htmlFor={`english-${publisher.id}`}>Or describe the rule in plain English</label>
        <textarea id={`english-${publisher.id}`} rows={2} value={english} onChange={(event) => setEnglish(event.target.value)} placeholder="No unsupported claims, up to two time-sensitive, old sources are fine" disabled={disabled} />
        <button className="btn btn-outline" onClick={fromEnglish} disabled={disabled || !english.trim()}>{busy === "english" ? "Reading…" : "Suggest limits"}</button>
      </div>
      {preview ? (
        <div className="preview-counts" aria-live="polite">
          <span><strong>{preview.passes}</strong> of 512 possible first checks pass</span>
          <span><strong>{preview.failReasons.claims}</strong> fail on claims</span>
          <span><strong>{preview.failReasons.sources}</strong> fail on sources</span>
          <span><strong>{preview.failReasons.agent}</strong> fail on the agent</span>
        </div>
      ) : null}
      {publisher.pendingRule ? <p className="muted">Circuit #{publisher.pendingRule.circuitId} is waiting for the authority&apos;s signature. Save the same limits to sign it.</p> : null}
      {canSetRules && !publisher.withdrawnAt ? (
        <button className="btn btn-primary" onClick={save} disabled={disabled || saved}>
          {saveLabel({ busy: busy === "save", saved, onChain: Boolean(publisher.keeper) })}
        </button>
      ) : (
        <p className="muted">{publisher.withdrawnAt ? "The circuit was withdrawn, so the rule can no longer change." : "Only owners and admins can change the rule."}</p>
      )}
      {message ? <p className="muted" role="status">{message}</p> : null}
    </section>
  );
}
