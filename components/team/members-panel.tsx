"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy } from "@phosphor-icons/react";
import type { WorkspaceSummary } from "@/components/account/account-context";
import { api, errorText } from "@/lib/client/api";
import { shortAddress } from "@/lib/client/wallet";

type Member = { wallet: string; role: "owner" | "admin" | "member"; joinedAt: string };

// For owners only: the team's members, their roles, and invite links.
export function MembersPanel({ workspace }: { workspace: WorkspaceSummary }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [inviteRole, setInviteRole] = useState<"member" | "admin">("member");
  const [invite, setInvite] = useState<{ url: string; expiresAt: string } | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setMembers((await api<{ members: Member[] }>(`/api/workspaces/${workspace.id}/members`)).members);
    } catch (failure) {
      setError(errorText(failure));
    }
  }, [workspace.id]);

  useEffect(() => {
    if (workspace.role === "owner") void load();
  }, [load, workspace.role]);

  if (workspace.role !== "owner") return null;

  async function act(run: () => Promise<unknown>) {
    setError("");
    try {
      await run();
      await load();
    } catch (failure) {
      setError(errorText(failure));
    }
  }

  return (
    <section className="card account-card">
      <h2>Members</h2>
      {workspace.kind === "individual" ? (
        <p className="muted">An Individual workspace has one member. To work with others, create a team from the workspace menu.</p>
      ) : (
        <div className="inline-form">
          <select aria-label="Role for the invite" value={inviteRole} onChange={(event) => setInviteRole(event.target.value as "member" | "admin")}>
            <option value="member">Member: views and runs campaigns</option>
            <option value="admin">Admin: also manages publishers, rules and API keys</option>
          </select>
          <button className="btn btn-primary" onClick={() => act(async () => setInvite(await api(`/api/workspaces/${workspace.id}/invites`, { body: { role: inviteRole } })))}>
            Create invite link
          </button>
        </div>
      )}
      {invite ? (
        <div className="key-reveal">
          <code>{invite.url}</code>
          <button className="btn btn-outline" onClick={() => navigator.clipboard?.writeText(invite.url)} aria-label="Copy invite link"><Copy size={15} /></button>
          <p className="muted">Works once, for one wallet, until {new Date(invite.expiresAt).toLocaleString()}.</p>
        </div>
      ) : null}
      <ul className="row-list">
        {members.map((member) => (
          <li key={member.wallet}>
            <span className="mono" title={member.wallet}>{shortAddress(member.wallet)}</span>
            {member.role === "owner" ? (
              <span className="pill">owner</span>
            ) : (
              <>
                <select aria-label={`Role of ${member.wallet}`} value={member.role} onChange={(event) => act(() => api(`/api/workspaces/${workspace.id}/members`, { method: "PATCH", body: { wallet: member.wallet, role: event.target.value } }))}>
                  <option value="member">member</option>
                  <option value="admin">admin</option>
                </select>
                <button className="btn btn-outline" onClick={() => act(() => api(`/api/workspaces/${workspace.id}/members`, { method: "DELETE", body: { wallet: member.wallet } }))}>Remove</button>
              </>
            )}
          </li>
        ))}
      </ul>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </section>
  );
}
