"use client";

import { ArrowSquareOut, Copy } from "@phosphor-icons/react";

// The published receipt on the publisher's X Layer DeWEB site.
export function ReceiptLink({ url }: { url: string }) {
  return (
    <div className="receipt-link">
      <a className="btn btn-primary" href={url} target="_blank" rel="noopener noreferrer"><ArrowSquareOut size={15} /> Open the receipt</a>
      <button className="btn btn-outline" onClick={() => navigator.clipboard?.writeText(url)} aria-label="Copy the receipt link"><Copy size={15} /></button>
      <span className="mono muted receipt-url">{url}</span>
    </div>
  );
}
