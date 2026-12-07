"use client";

import { useState } from "react";
import { SelfDeclared } from "@/components/account/page-shell";
import { api, errorText } from "@/lib/client/api";
import type { PublisherView } from "./publisher-list";

// A brand or creator this workspace publishes for. Nothing here is verified: the wallet is the identity.
export function PublisherForm({ workspaceId, onCreated }: { workspaceId: string; onCreated(publisher: PublisherView): void }) {
  const [kind, setKind] = useState<"brand" | "creator">("brand");
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [xHandle, setXHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { publisher } = await api<{ publisher: PublisherView }>(`/api/workspaces/${workspaceId}/publishers`, { body: { kind, name, website, xHandle } });
      onCreated(publisher);
      setName("");
      setWebsite("");
      setXHandle("");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card account-card stack-form" onSubmit={submit}>
      <h2>Add a publisher</h2>
      <div className="segmented" role="radiogroup" aria-label="Publisher kind">
        {(["brand", "creator"] as const).map((option) => (
          <button key={option} type="button" role="radio" aria-checked={kind === option} className={kind === option ? "segment active" : "segment"} onClick={() => setKind(option)}>
            {option === "brand" ? "Brand" : "Creator"}
          </button>
        ))}
      </div>
      <label>
        <span>Name <SelfDeclared /></span>
        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required placeholder={kind === "brand" ? "Allbirds" : "Your creator name"} />
      </label>
      <label>
        <span>Website <SelfDeclared /> <em className="muted">optional</em></span>
        <input value={website} onChange={(event) => setWebsite(event.target.value)} type="url" placeholder="https://" />
      </label>
      <label>
        <span>X handle <SelfDeclared /> <em className="muted">optional</em></span>
        <input value={xHandle} onChange={(event) => setXHandle(event.target.value)} placeholder="@handle" maxLength={16} />
      </label>
      <p className="muted">These are shown on every receipt as self-declared. Flusso does not verify them, and the workspace owner&apos;s wallet signs for this publisher on X Layer.</p>
      <button className="btn btn-primary" disabled={busy || !name.trim()}>{busy ? "Adding…" : "Add publisher"}</button>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </form>
  );
}
