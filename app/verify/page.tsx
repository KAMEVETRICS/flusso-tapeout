"use client";

import { useEffect, useState } from "react";
import { PageShell } from "@/components/account/page-shell";
import { api, errorText } from "@/lib/client/api";
import type { VerifyReport } from "@/lib/verify/verify-receipt";

const CHECKS: Array<{ key: keyof Pick<VerifyReport, "fileIntact" | "issuedByFlusso" | "ruleMatchesLimits" | "checksReplayed" | "finalInputsMatchClaims">; label: string }> = [
  { key: "fileIntact", label: "The page is the file recorded on X Layer, unchanged since publishing" },
  { key: "issuedByFlusso", label: "Its keeper was set up by Flusso" },
  { key: "ruleMatchesLimits", label: "The rule circuit on chain is the one its stated limits build" },
  { key: "checksReplayed", label: "Every check is on chain and replays through step() to the same decision, ending in PUBLISH" },
  { key: "finalInputsMatchClaims", label: "The last check's inputs match the claims shown" }
];

function mark(value: boolean | null) {
  if (value === null) return <span className="pill">not checked</span>;
  return value ? <span className="verify-yes" aria-label="yes">✓</span> : <span className="verify-no" aria-label="no">✗</span>;
}

function Verify() {
  const [url, setUrl] = useState("");
  const [sources, setSources] = useState(true);
  const [report, setReport] = useState<VerifyReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const given = new URLSearchParams(window.location.search).get("url");
    if (given) setUrl(given);
  }, []);

  async function run(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setReport(null);
    try {
      setReport(await api<VerifyReport>(`/api/verify?url=${encodeURIComponent(url)}${sources ? "&sources=1" : ""}`));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="account-column">
      <form className="card account-card stack-form" onSubmit={run}>
        <label>
          <span>Receipt address</span>
          <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://…tapekit.org/c/…/index.html" required />
        </label>
        <label className="check"><input type="checkbox" checked={sources} onChange={(event) => setSources(event.target.checked)} /> Also re-read every source and check its quote and numbers</label>
        <button className="btn btn-primary" disabled={busy || !url.trim()}>{busy ? "Checking X Layer…" : "Verify"}</button>
        {error ? <p className="form-error" role="alert">{error}</p> : null}
      </form>
      {report ? (
        <section className="card account-card">
          <h2>{report.problems.length ? "Some checks failed" : "Everything checks out"}</h2>
          <ul className="verify-list">
            {CHECKS.map((check) => <li key={check.key}>{mark(report[check.key])} {check.label}</li>)}
          </ul>
          {report.sources.length ? (
            <>
              <h2>Sources</h2>
              <ul className="verify-list">
                {report.sources.map((source, index) => (
                  <li key={index}>
                    {source.skipped ? <span className="pill">skipped</span> : mark(source.quoteFound && source.numbersMatch)}
                    <span><strong>{source.claim}</strong><br /><span className="mono muted">{source.url}</span>{source.skipped ? <span className="muted"> · {source.skipped}</span> : null}{source.secondModelAgrees === false ? <span className="muted"> · the second model disagrees</span> : null}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {report.problems.length ? (
            <ul className="problem-list">{report.problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>
          ) : null}
          <p className="muted">A receipt shows the publisher&apos;s rule was applied at every check. It does not prove every claim is true: if a source is wrong, a claim that quotes it is wrong too.</p>
        </section>
      ) : null}
    </div>
  );
}

export default function VerifyPage() {
  return (
    <PageShell title="Verify a receipt" subtitle="Check any Flusso receipt against X Layer, and re-read its sources." requireSignIn={false}>
      <Verify />
    </PageShell>
  );
}
