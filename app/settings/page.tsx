"use client";

import { useAccount } from "@/components/account/account-context";
import { PageShell } from "@/components/account/page-shell";
import { ApiKeysPanel } from "@/components/team/api-keys-panel";
import { MembersPanel } from "@/components/team/members-panel";

function Settings() {
  const { workspace } = useAccount();
  if (!workspace) return null;
  return (
    <div className="account-column">
      <section className="card account-card">
        <h2>{workspace.name}</h2>
        <p className="muted">
          {workspace.kind === "team" ? "Team workspace" : "Individual workspace"} · your role: {workspace.role}.
          Whoever submits a campaign pays for it from their own wallet; there is no shared balance.
        </p>
      </section>
      <MembersPanel workspace={workspace} />
      <ApiKeysPanel workspace={workspace} />
    </div>
  );
}

export default function SettingsPage() {
  return (
    <PageShell title="Team" subtitle="Members, invites and API keys for the selected workspace.">
      <Settings />
    </PageShell>
  );
}
