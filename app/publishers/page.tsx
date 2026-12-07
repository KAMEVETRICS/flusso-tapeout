"use client";

import { useCallback, useEffect, useState } from "react";
import { useAccount } from "@/components/account/account-context";
import { PageShell, SelfDeclared } from "@/components/account/page-shell";
import { LimitsEditor } from "@/components/publishers/limits-editor";
import { PublisherForm } from "@/components/publishers/publisher-form";
import { chainState, PublisherList, TakeSiteButton, type PublisherView } from "@/components/publishers/publisher-list";
import { can } from "@/lib/accounts/permissions";
import { api, errorText } from "@/lib/client/api";
import { shortAddress } from "@/lib/client/wallet";

function Publishers() {
  const { workspace } = useAccount();
  const [publishers, setPublishers] = useState<PublisherView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!workspace) return;
    try {
      const list = (await api<{ publishers: PublisherView[] }>(`/api/workspaces/${workspace.id}/publishers`)).publishers;
      setPublishers(list);
      setSelectedId((current) => (list.some((p) => p.id === current) ? current : list[0]?.id ?? null));
    } catch (failure) {
      setError(errorText(failure));
    }
  }, [workspace]);

  useEffect(() => { void load(); }, [load]);
  if (!workspace) return null;
  const selected = publishers.find((publisher) => publisher.id === selectedId) ?? null;

  return (
    <div className="account-columns">
      <div className="account-column">
        <PublisherList publishers={publishers} selectedId={selectedId} onSelect={setSelectedId} />
        {can(workspace.role, "manage_publishers") ? (
          <PublisherForm workspaceId={workspace.id} onCreated={(publisher) => { setPublishers([...publishers, publisher]); setSelectedId(publisher.id); }} />
        ) : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
      </div>
      {selected ? (
        <div className="account-column">
          <section className="card account-card">
            <h2>{selected.name} <SelfDeclared /></h2>
            <dl className="facts">
              <dt>Kind</dt><dd>{selected.kind === "brand" ? "Brand" : "Creator"}</dd>
              <dt>Website</dt><dd>{selected.website ? <>{selected.website} <SelfDeclared /></> : <span className="muted">none given</span>}</dd>
              <dt>X handle</dt><dd>{selected.xHandle ? <>{selected.xHandle} <SelfDeclared /></> : <span className="muted">none given</span>}</dd>
              <dt>Authority</dt><dd className="mono" title={selected.authorityWallet}>{shortAddress(selected.authorityWallet)}</dd>
              <dt>X Layer</dt><dd>{chainState(selected)}</dd>
              {selected.siteName ? <><dt>Site</dt><dd className="mono">{selected.siteName}</dd></> : null}
            </dl>
            {can(workspace.role, "manage_publishers") ? <TakeSiteButton publisher={selected} onDone={load} /> : null}
          </section>
          <LimitsEditor publisher={selected} canSetRules={can(workspace.role, "set_rules")} onSaved={load} />
        </div>
      ) : null}
    </div>
  );
}

export default function PublishersPage() {
  return (
    <PageShell title="Publishers" subtitle="The brands and creators you publish for, and the rule each one's campaigns must pass on X Layer.">
      <Publishers />
    </PageShell>
  );
}
