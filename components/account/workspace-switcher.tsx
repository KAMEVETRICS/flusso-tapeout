"use client";

import { useState } from "react";
import { api, errorText } from "@/lib/client/api";
import { useAccount } from "./account-context";

// Switches between the wallet's workspaces, and creates a team.
export function WorkspaceSwitcher() {
  const { me, workspace, selectWorkspace, refresh } = useAccount();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");

  if (!me || !workspace) return null;

  async function createTeam() {
    setError("");
    try {
      const { id } = await api<{ id: string }>("/api/workspaces", { body: { name } });
      await refresh();
      selectWorkspace(id);
      setCreating(false);
      setName("");
    } catch (failure) {
      setError(errorText(failure));
    }
  }

  return (
    <span className="workspace-switcher">
      <select
        aria-label="Workspace"
        value={workspace.id}
        onChange={(event) => (event.target.value === "new" ? setCreating(true) : selectWorkspace(event.target.value))}
      >
        {me.workspaces.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name} · {item.kind === "team" ? "Team" : "Individual"} · {item.role}
          </option>
        ))}
        <option value="new">New team…</option>
      </select>
      {creating ? (
        <span className="inline-form">
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Team name" maxLength={80} autoFocus />
          <button className="btn btn-primary" onClick={createTeam} disabled={name.trim().length < 2}>Create</button>
          <button className="btn btn-outline" onClick={() => setCreating(false)}>Cancel</button>
        </span>
      ) : null}
      {error ? <span className="form-error" role="alert">{error}</span> : null}
    </span>
  );
}
