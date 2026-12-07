// An unpaid order's quote: how long it can be paid, and what the browser needs to pay it.
import process from "node:process";
import type { OrderRecord } from "./orders";
import type { PaymentRequirements } from "./x402";

export const QUOTE_MINUTES = 15;

export type BrowserPaymentMode = "x402" | "transfer";
export type OpenQuote = { expired: true } | { expired: false; requirements: PaymentRequirements; paymentMode: BrowserPaymentMode };

export function quoteExpired(createdAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - createdAt.getTime() > QUOTE_MINUTES * 60_000;
}

// The browser signs an x402 authorization, or under the fallback sends the transfer itself.
export function browserPaymentMode(env: Record<string, string | undefined> = process.env): BrowserPaymentMode {
  return env.PAYMENTS_MODE?.trim().toLowerCase() === "transfer" ? "transfer" : "x402";
}

// Null once the order is paid, or while a payment for it is being confirmed.
export function openQuote(order: Pick<OrderRecord, "status" | "createdAt" | "requirements">, now: Date = new Date(), env: Record<string, string | undefined> = process.env): OpenQuote | null {
  if (order.status !== "quoted") return null;
  if (quoteExpired(order.createdAt, now)) return { expired: true };
  return { expired: false, requirements: order.requirements, paymentMode: browserPaymentMode(env) };
}
