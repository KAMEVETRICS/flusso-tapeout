"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy } from "@phosphor-icons/react";
import type { WorkspaceSummary } from "@/components/account/account-context";
import { can } from "@/lib/accounts/permissions";
import { api, errorText } from "@/lib/client/api";

type ApiKey = { id: string; name: string; publisherIds: string[]; createdAt: string; revokedAt: string | null };
type Publisher = { id: string; name: string };

// API keys let agents use Flusso through MCP for the publishers they name. A new key is shown once.
export function ApiKeysPanel({ workspace }: { workspace: WorkspaceSummary }) {
  const allowed = can(workspace.role, "manage_api_keys");
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [publishers, setPublishers] = useState<Publisher[]>([]);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [created, setCreated] = useState<{ key: string; name: string } | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [keyList, publisherList] = await Promise.all([
        api<{ keys: ApiKey[] }>(`/api/workspaces/${workspace.id}/api-keys`),
        api<{ publishers: Publisher[] }>(`/api/workspaces/${workspace.id}/publishers`)
      ]);
      setKeys(keyList.keys);
      setPublishers(publisherList.publishers);
    } catch (failure) {
      setError(errorText(failure));
    }
  }, [workspace.id]);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  if (!allowed) return null;

  async function createKey() {
    setError("");
    try {
      const { key } = await api<{ id: string; key: string }>(`/api/workspaces/${workspace.id}/api-keys`, { body: { name, publisherIds: chosen } });
      setCreated({ key, name });
      setName("");
      setChosen([]);
      await load();
    } catch (failure) {
      setError(errorText(failure));
    }
  }

  async function revoke(keyId: string) {
    setError("");
    try {
      await api(`/api/workspaces/${workspace.id}/api-keys`, { method: "DELETE", body: { keyId } });
      await load();
    } catch (failure) {
      setError(errorText(failure));
    }
  }

  return (
    <section className="card account-card">
      <h2>API keys for agents</h2>
      <p className="muted">An agent with a key can quote and pay for campaigns through Flusso&apos;s MCP server, only for the publishers you choose.</p>
      {created ? (
        <div className="key-reveal" role="status">
          <strong>{created.name}</strong>
          <code>{created.key}</code>
          <button className="btn btn-outline" onClick={() => navigator.clipboard?.writeText(created.key)} aria-label="Copy API key"><Copy size={15} /></button>
          <p className="muted">Copy it now: Flusso keeps only a hash and will not show it again.</p>
          <button className="btn btn-outline" onClick={() => setCreated(null)}>Done</button>
        </div>
      ) : null}
      {publishers.length ? (
        <div className="stack-form">
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Key name, such as Research agent" maxLength={80} />
          <fieldset className="check-list">
            <legend>Publishers this key may use</legend>
            {publishers.map((publisher) => (
              <label key={publisher.id}>
                <input type="checkbox" checked={chosen.includes(publisher.id)} onChange={(event) => setChosen(event.target.checked ? [...chosen, publisher.id] : chosen.filter((id) => id !== publisher.id))} />
                {publisher.name}
              </label>
            ))}
          </fieldset>
          <button className="btn btn-primary" onClick={createKey} disabled={!name.trim() || !chosen.length}>Create key</button>
        </div>
      ) : (
        <p className="muted">Add a publisher first: every key is limited to publishers you name.</p>
      )}
      <ul className="row-list">
        {keys.map((key) => (
          <li key={key.id}>
            <span>{key.name}</span>
            <span className="muted">{key.publisherIds.length} publisher{key.publisherIds.length === 1 ? "" : "s"} · created {new Date(key.createdAt).toLocaleDateString()}</span>
            {key.revokedAt ? <span className="pill">revoked</span> : <button className="btn btn-outline" onClick={() => revoke(key.id)}>Revoke</button>}
          </li>
        ))}
      </ul>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </section>
  );
}
