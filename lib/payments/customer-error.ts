import type { OrderRecord } from "./orders";

// What an order's customer is told about its last problem. The stored error is for Flusso: it can be
// any error's text, such as viem's, which includes the RPC address. So only messages written for
// customers pass through: the payment's, and why an order was stopped.
export function customerError({ status, error }: Pick<OrderRecord, "status" | "error">): string | null {
  if (!error) return null;
  if (status === "quoted" || status === "settling" || status === "stopped") return error;
  if (status === "failed" || status === "refunded") return "something went wrong on Flusso's side, and it could not finish the campaign within 24 hours.";
  return "something went wrong on Flusso's side. It is trying again, and refunds the fee if it can't finish within 24 hours.";
}
