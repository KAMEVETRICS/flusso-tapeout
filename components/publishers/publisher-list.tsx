"use client";

import { useState } from "react";
import { SelfDeclared } from "@/components/account/page-shell";
import type { RuleLimits } from "@/lib/circuit/rule";
import { api, errorText } from "@/lib/client/api";
import { shortAddress, signTypedDataFromServer } from "@/lib/client/wallet";
import type { Address, TypedDataDefinition } from "viem";

// A publisher as the API sends it: circuit IDs are decimal strings.
export type PublisherView = {
  id: string;
  workspaceId: string;
  kind: "brand" | "creator";
  name: string;
  website: string | null;
  xHandle: string | null;
  authorityWallet: Address;
  limits: RuleLimits;
  staleDays: number;
  keeper: Address | null;
  homeCircuitId: string | null;
  ruleCircuitId: string | null;
  siteName: string | null;
  siteOpen: boolean;
  pendingRule: { circuitId: string; limits: RuleLimits } | null;
  withdrawnAt: string | null;
};

export function chainState(publisher: PublisherView): string {
  if (publisher.withdrawnAt) return "Circuit withdrawn to the publisher";
  if (publisher.keeper) return `On X Layer · rule circuit #${publisher.ruleCircuitId}`;
  return "Goes on X Layer with its first paid campaign";
}

export function PublisherList({ publishers, selectedId, onSelect }: { publishers: PublisherView[]; selectedId: string | null; onSelect(id: string): void }) {
  if (!publishers.length) return <p className="muted">No publishers yet. Add the brand or creator you publish for.</p>;
  return (
    <ul className="publisher-list">
      {publishers.map((publisher) => (
        <li key={publisher.id}>
          <button className={publisher.id === selectedId ? "publisher-row active" : "publisher-row"} onClick={() => onSelect(publisher.id)}>
            <span className="publisher-name">{publisher.name} <SelfDeclared /></span>
            <span className="muted">{publisher.kind === "brand" ? "Brand" : "Creator"} · {chainState(publisher)}</span>
            {publisher.website || publisher.xHandle ? (
              <span className="muted">{[publisher.website, publisher.xHandle].filter(Boolean).join(" · ")} <SelfDeclared /></span>
            ) : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

// Hands the circuit, and with it the site, to the publisher's authority wallet. Afterwards Flusso can
// no longer check or publish campaigns for this publisher, so the button explains that first.
export function TakeSiteButton({ publisher, onDone }: { publisher: PublisherView; onDone(): void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  if (!publisher.keeper || publisher.withdrawnAt) return null;

  async function withdraw() {
    setBusy(true);
    setMessage("");
    try {
      const { deadline, typedData } = await api<{ deadline: string; typedData: TypedDataDefinition }>(`/api/publishers/${publisher.id}/withdraw`);
      const { signature } = await signTypedDataFromServer(typedData, publisher.authorityWallet);
      const { txHash } = await api<{ txHash: string | null }>(`/api/publishers/${publisher.id}/withdraw`, { body: { deadline, signature } });
      setMessage(txHash ? `Done. Transaction ${shortAddress(txHash)}.` : "Done.");
      setConfirming(false);
      onDone();
    } catch (failure) {
      setMessage(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="take-site">
      {confirming ? (
        <div className="inline-confirm" role="alertdialog" aria-label="Take your site">
          <p>
            This moves the circuit and the site at <strong>{publisher.siteName ?? "your TapeKit address"}</strong> to {shortAddress(publisher.authorityWallet)}.
            After that, Flusso can no longer check or publish campaigns for {publisher.name}, and this cannot be undone from Flusso.
          </p>
          <button className="btn btn-primary" onClick={withdraw} disabled={busy}>{busy ? "Check your wallet…" : "Sign and take my site"}</button>
          <button className="btn btn-outline" onClick={() => setConfirming(false)} disabled={busy}>Keep it with Flusso</button>
        </div>
      ) : (
        <button className="btn btn-outline" onClick={() => setConfirming(true)}>Take your site</button>
      )}
      {message ? <p className="muted" role="status">{message}</p> : null}
    </div>
  );
}
