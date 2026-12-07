"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAccount } from "@/components/account/account-context";
import { PageShell } from "@/components/account/page-shell";
import { NewCampaign } from "@/components/campaign/new-campaign";
import { api, errorText } from "@/lib/client/api";
import { QUOTE_EXPIRED_LABEL, STATUS_LABELS } from "@/components/campaign/status";

type CampaignRow = { id: string; subject: string; status: keyof typeof STATUS_LABELS; quoteExpired: boolean; usdt: string; receiptUrl: string | null; createdAt: string };

function Campaigns() {
  const { workspace } = useAccount();
  const [campaigns, setCampaigns] = useState<CampaignRow[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!workspace) return;
    api<{ campaigns: CampaignRow[] }>(`/api/workspaces/${workspace.id}/campaigns`)
      .then(({ campaigns: list }) => setCampaigns(list))
      .catch((failure) => setError(errorText(failure)));
  }, [workspace]);

  if (!workspace) return null;
  return (
    <div className="account-columns">
      <div className="account-column">
        <NewCampaign workspace={workspace} />
      </div>
      <div className="account-column">
        <section className="card account-card">
          <h2>Campaigns</h2>
          {campaigns.length ? (
            <ul className="row-list">
              {campaigns.map((campaign) => (
                <li key={campaign.id}>
                  <Link href={`/campaigns/${campaign.id}`}>{campaign.subject}</Link>
                  <span className="pill">{campaign.quoteExpired ? QUOTE_EXPIRED_LABEL : STATUS_LABELS[campaign.status] ?? campaign.status}</span>
                  <span className="muted">{campaign.usdt} USD₮0 · {new Date(campaign.createdAt).toLocaleDateString()}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No campaigns yet.</p>
          )}
          {error ? <p className="form-error" role="alert">{error}</p> : null}
        </section>
      </div>
    </div>
  );
}

export default function CampaignsPage() {
  return (
    <PageShell title="Campaigns" subtitle="Pay per campaign. Each one is checked against its publisher's rule on X Layer and gets a public receipt.">
      <Campaigns />
    </PageShell>
  );
}
