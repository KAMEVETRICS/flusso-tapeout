"use client";

import Link from "next/link";
import { use, useState } from "react";
import { useAccount } from "@/components/account/account-context";
import { PageShell } from "@/components/account/page-shell";
import { api, errorText } from "@/lib/client/api";

function Join({ token }: { token: string }) {
  const { refresh, selectWorkspace } = useAccount();
  const [joined, setJoined] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function join() {
    setBusy(true);
    setError("");
    try {
      const { workspaceId } = await api<{ workspaceId: string }>(`/api/invites/${encodeURIComponent(token)}`, { body: {} });
      await refresh();
      selectWorkspace(workspaceId);
      setJoined(true);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card account-card">
      {joined ? (
        <>
          <p>You joined the team.</p>
          <Link className="btn btn-primary" href="/publishers">Go to publishers</Link>
        </>
      ) : (
        <>
          <p>This link adds the wallet you are signed in with to a team. It works once.</p>
          <button className="btn btn-primary" onClick={join} disabled={busy}>{busy ? "Joining…" : "Join the team"}</button>
        </>
      )}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </section>
  );
}

export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  return (
    <PageShell title="Team invite">
      <Join token={token} />
    </PageShell>
  );
}
