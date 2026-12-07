// How each order status reads to the customer.
export const STATUS_LABELS = {
  quoted: "Waiting for payment",
  settling: "Confirming payment",
  paid: "Paid",
  generating: "Writing",
  checking: "Checking",
  publishing: "Publishing",
  published: "Published",
  held: "Held",
  failed: "Failed",
  refunded: "Refunded",
  stopped: "Stopped"
} as const;

// An unpaid order whose quote has expired keeps the "quoted" status.
export const QUOTE_EXPIRED_LABEL = "Quote expired";

export type OrderStatusName = keyof typeof STATUS_LABELS;
export const FINAL_STATUSES: OrderStatusName[] = ["published", "refunded", "stopped"];
