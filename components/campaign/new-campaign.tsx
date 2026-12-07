"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { WorkspaceSummary } from "@/components/account/account-context";
import { PayQuote, type PayableQuote } from "@/components/campaign/pay-quote";
import { can } from "@/lib/accounts/permissions";
import { api, errorText } from "@/lib/client/api";
import { PRICING } from "@/config/pricing";
import { quoteFee, quoteOrder } from "@/lib/payments/pricing";

type Publisher = { id: string; name: string; withdrawnAt: string | null; siteOpen: boolean };
type Quote = PayableQuote & { orderId: string; usdt: string };
const PLATFORMS = ["X", "LinkedIn", "Newsletter", "Discord", "Mirror", "Medium", "Instagram", "TikTok"] as const;
// A brief handed over from the campaign studio (lib: sessionStorage, this tab only).
export const DRAFT_BRIEF_KEY = "flusso.draftBrief";

function readDraft(): { website?: string; goal?: string; audience?: string; platforms?: string[] } {
  try {
    const raw = window.sessionStorage.getItem(DRAFT_BRIEF_KEY);
    window.sessionStorage.removeItem(DRAFT_BRIEF_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

// A campaign in three steps: the brief, the quote, one payment. Work starts once the payment settles.
export function NewCampaign({ workspace }: { workspace: WorkspaceSummary }) {
  const router = useRouter();
  const [publishers, setPublishers] = useState<Publisher[]>([]);
  const [publisherId, setPublisherId] = useState("");
  const [subject, setSubject] = useState("");
  const [website, setWebsite] = useState("");
  const [goal, setGoal] = useState("");
  const [audience, setAudience] = useState("");
  const [platforms, setPlatforms] = useState<string[]>(["X", "LinkedIn"]);
  const [deliveryNotes, setDeliveryNotes] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const draft = readDraft();
    if (draft.website) setWebsite(draft.website);
    if (draft.goal) setGoal(draft.goal);
    if (draft.audience) setAudience(draft.audience);
    if (draft.platforms?.length) setPlatforms(draft.platforms.filter((p) => (PLATFORMS as readonly string[]).includes(p)));
  }, []);

  useEffect(() => {
    api<{ publishers: Publisher[] }>(`/api/workspaces/${workspace.id}/publishers`)
      .then(({ publishers: list }) => {
        const usable = list.filter((p) => !p.withdrawnAt);
        setPublishers(usable);
        setPublisherId((current) => current || usable[0]?.id || "");
      })
      .catch((failure) => setError(errorText(failure)));
  }, [workspace.id]);

  if (!can(workspace.role, "run_campaigns")) return null;
  if (!publishers.length) return <p className="card account-card muted">Add a publisher first: every campaign is published, and checked, for one.</p>;

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy("");
    }
  }

  const needsSetup = !publishers.find((p) => p.id === publisherId)?.siteOpen;

  const getQuote = () => run("quote", async () => {
    setQuote(await api<Quote>("/api/campaigns/quote", { body: { workspaceId: workspace.id, publisherId, subject, brief: { website, goal, audience, platforms, deliveryNotes } } }));
  });

  return (
    <section className="card account-card stack-form">
      <h2>New campaign</h2>
      {quote ? (
        <PayQuote orderId={quote.orderId} usdt={quote.usdt} quote={quote} onPaid={() => router.push(`/campaigns/${quote.orderId}`)} onChangeBrief={() => setQuote(null)} />
      ) : (
        <>
          <label>
            <span>Publisher</span>
            <select value={publisherId} onChange={(event) => setPublisherId(event.target.value)}>
              {publishers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>
            <span>What the campaign is about <em className="muted">a brand or project; defaults to the publisher</em></span>
            <input value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={120} placeholder="Allbirds" />
          </label>
          <label>
            <span>Its website</span>
            <input value={website} onChange={(event) => setWebsite(event.target.value)} type="url" placeholder="https://" required />
          </label>
          <label>
            <span>Goal</span>
            <input value={goal} onChange={(event) => setGoal(event.target.value)} maxLength={500} placeholder="Grow newsletter signups ahead of the launch" required />
          </label>
          <label>
            <span>Audience <em className="muted">optional</em></span>
            <input value={audience} onChange={(event) => setAudience(event.target.value)} maxLength={300} />
          </label>
          <fieldset className="check-list">
            <legend>Platforms</legend>
            {PLATFORMS.map((platform) => (
              <label key={platform}>
                <input type="checkbox" checked={platforms.includes(platform)} onChange={(event) => setPlatforms(event.target.checked ? [...platforms, platform] : platforms.filter((p) => p !== platform))} />
                {platform} <span className="muted">{quoteFee({ platforms: [platform] }).usdt} USD₮0</span>
              </label>
            ))}
          </fieldset>
          <label>
            <span>How you want it delivered <em className="muted">optional</em></span>
            <textarea
              value={deliveryNotes}
              onChange={(event) => setDeliveryNotes(event.target.value)}
              maxLength={1000}
              rows={3}
              placeholder="e.g. 10 articles for X, or 10 image slides across 5 TikTok carousels"
            />
          </label>
          {platforms.length ? (
            needsSetup
              ? <p className="muted">Price: {quoteOrder({ platforms }, { setup: true }).usdt} USD₮0, including a one-time {PRICING.publisherSetupUsdt} USD₮0 setup fee for this publisher's receipt site on X Layer</p>
              : <p className="muted">Price: {quoteFee({ platforms }).usdt} USD₮0</p>
          ) : null}
          <button className="btn btn-primary" onClick={getQuote} disabled={Boolean(busy) || !publisherId || !website || goal.trim().length < 5 || !platforms.length}>
            {busy === "quote" ? "Pricing…" : "Get a quote"}
          </button>
        </>
      )}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </section>
  );
}
