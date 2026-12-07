"use client";

import { useState } from "react";
import { useAccount } from "@/components/account/account-context";
import { api, errorText } from "@/lib/client/api";
import { requireSignedInWallet, sendTransferPayment, signPayment } from "@/lib/client/pay";
import { connectWallet } from "@/lib/client/wallet";
import type { BrowserPaymentMode } from "@/lib/payments/open-quote";
import type { PaymentRequirements } from "@/lib/payments/x402";

export type PayableQuote = { requirements: PaymentRequirements; paymentMode: BrowserPaymentMode; setupUsdt?: string };

// Pays one quote: in the new campaign form, and on the page of a campaign that isn't paid yet.
export function PayQuote({ orderId, usdt, quote, onPaid, onChangeBrief }: { orderId: string; usdt: string; quote: PayableQuote; onPaid(): void; onChangeBrief?(): void }) {
  const { me } = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function pay() {
    setBusy(true);
    setError("");
    try {
      const { client, address } = await connectWallet();
      const transfer = quote.paymentMode === "transfer";
      if (transfer) requireSignedInWallet(address, me?.wallet ?? "");
      const payment = transfer ? await sendTransferPayment(client, quote.requirements) : await signPayment(client, quote.requirements);
      await api(`/api/campaigns/${orderId}/pay`, { body: { payment } });
      onPaid();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="quote-box">
      <p className="quote-fee"><strong>{usdt} USD₮0</strong> for this campaign</p>
      {quote.setupUsdt && quote.setupUsdt !== "0" ? <p className="muted">Includes a one-time {quote.setupUsdt} USD₮0 setup fee for this publisher's receipt site on X Layer. Later campaigns for this publisher don't pay it.</p> : null}
      <p className="muted">
        {quote.paymentMode === "transfer"
          ? "Your wallet sends the fee to Flusso on X Layer. Work starts once it is confirmed."
          : "Your wallet signs one payment for exactly this amount; you need no OKB for gas. Work starts once it settles on X Layer. If the campaign holds, the fee comes back to the same wallet."}
      </p>
      <div className="btn-group">
        <button className="btn btn-primary" onClick={pay} disabled={busy}>{busy ? "Check your wallet…" : `Pay ${usdt} USD₮0`}</button>
        {onChangeBrief ? <button className="btn btn-outline" onClick={onChangeBrief} disabled={busy}>Change the brief</button> : null}
      </div>
      <p className="muted">The quote holds for 15 minutes.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </div>
  );
}
