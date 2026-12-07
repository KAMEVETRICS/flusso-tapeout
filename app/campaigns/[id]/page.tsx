"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import { PageShell } from "@/components/account/page-shell";
import { CheckTimeline, type CheckView } from "@/components/campaign/check-timeline";
import { Deliverables } from "@/components/campaign/deliverables";
import { PayQuote, type PayableQuote } from "@/components/campaign/pay-quote";
import { ReceiptLink } from "@/components/campaign/receipt-link";
import { FINAL_STATUSES, QUOTE_EXPIRED_LABEL, STATUS_LABELS, type OrderStatusName } from "@/components/campaign/status";
import { api, errorText } from "@/lib/client/api";
import { DELIVERABLE_STATUSES } from "@/lib/payments/deliverables";
import { EXPLORER_TX_URL } from "@/lib/receipt/words";

type Status = {
  id: string;
  status: OrderStatusName;
  subject: string;
  usdt: string;
  payer: string | null;
  paymentTx: string | null;
  refundTx: string | null;
  receiptUrl: string | null;
  error: string | null;
  quote: { expired: true } | ({ expired: false } & PayableQuote) | null;
  checks: CheckView[];
};
const POLL_MS = 3_000;

function heldReasons(checks: CheckView[]): string[] {
  const last = checks.at(-1);
  if (!last) return [];
  const reasons: string[] = [];
  if (last.output.failClaims) reasons.push("claims still over the publisher's limits");
  if (last.output.failSources) reasons.push("sources the rule does not accept (stale or secondary only)");
  if (last.output.failAgent) reasons.push("the evidence agent's plan is missing");
  return reasons;
}

function TxLink({ hash }: { hash: string }) {
  return <a className="mono" href={EXPLORER_TX_URL + hash} target="_blank" rel="noopener noreferrer" title={hash}>{hash.slice(0, 10)}…{hash.slice(-6)}</a>;
}

function Campaign({ id }: { id: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  // Starts the updates again after paying: they stop for an order that can't change by itself.
  const [paidCount, setPaidCount] = useState(0);
  const onPaid = useCallback(() => setPaidCount((count) => count + 1), []);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await api<Status>(`/api/campaigns/${id}/status`);
        if (stopped) return;
        setStatus(next);
        setError("");
        if (FINAL_STATUSES.includes(next.status) || next.quote?.expired) return;
      } catch (failure) {
        if (!stopped) setError(errorText(failure));
      }
      if (!stopped) timer = window.setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [id, paidCount]);

  if (!status) return error ? <p className="form-error" role="alert">{error}</p> : <p className="muted">Loading…</p>;
  const checking = status.status === "checking";
  const attempt = status.checks.length + (checking ? 1 : 0);
  const steps: OrderStatusName[] = ["settling", "generating", "checking", "publishing", "published"];
  const reached = steps.indexOf(status.status === "paid" ? "generating" : status.status);

  return (
    <div className="account-column">
      <section className="card account-card">
        <h2>{status.subject}</h2>
        <p className="status-line">
          <span className="pill">{status.quote?.expired ? QUOTE_EXPIRED_LABEL : STATUS_LABELS[status.status] ?? status.status}</span>
          {checking ? <span className="muted">attempt {attempt} of at most 4</span> : null}
          <span className="muted">{status.usdt} USD₮0</span>
        </p>
        {reached >= 0 ? (
          <ol className="stage-line" aria-label="Progress">
            {steps.map((step, index) => (
              <li key={step} className={index < reached ? "done" : index === reached ? "current" : ""}>{STATUS_LABELS[step]}</li>
            ))}
          </ol>
        ) : null}
        {status.paymentTx ? <p className="muted">Payment: <TxLink hash={status.paymentTx} /></p> : null}
        {status.receiptUrl ? <ReceiptLink url={status.receiptUrl} /> : null}
        {status.status === "held" || status.status === "refunded" || status.status === "failed" ? (
          <div className="inline-confirm">
            <p>
              {status.status === "failed" ? "Flusso could not finish this campaign." : "The campaign did not pass its publisher's rule after REPAIR, REPAIR and STRIP, so it was held and not published."}
              {heldReasons(status.checks).length ? " The last check failed on " + heldReasons(status.checks).join(", ") + "." : ""}
            </p>
            {status.refundTx?.startsWith("0x") ? <p>The fee was refunded to the paying wallet: <TxLink hash={status.refundTx} /></p> : <p className="muted">The fee is being refunded to the paying wallet.</p>}
          </div>
        ) : null}
        {status.status === "stopped" ? (
          <div className="inline-confirm">
            <p>Flusso stopped this campaign because the publisher's own wallet acted on its keeper while it ran ({status.error}). Its checks are not Flusso's verdict, so the fee is not refunded automatically. The posts written so far are below; contact Flusso if this was a mistake.</p>
          </div>
        ) : null}
        {status.quote?.expired ? <p>This quote expired after 15 minutes, so it can no longer be paid. <Link href="/campaigns">Start a new campaign</Link> to get a new one.</p> : null}
        {status.quote && !status.quote.expired ? <PayQuote orderId={id} usdt={status.usdt} quote={status.quote} onPaid={onPaid} /> : null}
        {status.error && !FINAL_STATUSES.includes(status.status) ? <p className="muted">Last problem: {status.error}</p> : null}
      </section>
      {DELIVERABLE_STATUSES.has(status.status) ? (
        <section className="card account-card">
          <h2>Posts</h2>
          <Deliverables campaignId={id} />
        </section>
      ) : null}
      <section className="card account-card">
        <h2>Checks on X Layer</h2>
        <CheckTimeline checks={status.checks} running={!status.quote && !FINAL_STATUSES.includes(status.status)} />
      </section>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </div>
  );
}

export default function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <PageShell title="Campaign">
      <Campaign id={id} />
    </PageShell>
  );
}
