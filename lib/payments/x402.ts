// x402 version 2 shapes (docs/integration-notes.md §2): one "exact" payment in USD₮0 on X Layer, signed
// once by the payer as an EIP-3009 TransferWithAuthorization; the facilitator submits it and pays the gas.
import { Buffer } from "node:buffer";
import { getAddress, type Address, type Hash, type Hex } from "viem";
import { z } from "zod";
import { XLAYER } from "../chain/xlayer";
import { HttpError } from "../http";

export const X402_VERSION = 2;
export const X402_NETWORK = "eip155:196";
// The payer's signature is good for five minutes.
export const PAYMENT_TIMEOUT_SECONDS = 300;
// USD₮0's EIP-712 domain, recovered from its DOMAIN_SEPARATOR (docs/integration-notes.md §3).
export const USDT0_DOMAIN = { name: "USD₮0", version: "1" } as const;

export type PaymentRequirements = {
  scheme: "exact";
  network: typeof X402_NETWORK;
  asset: Address;
  amount: string; // atomic units, 6 decimals
  payTo: Address;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string };
};
export type PaymentResource = { url: string; description?: string; mimeType?: string };
export type PaymentRequired = { x402Version: 2; error?: string; resource: PaymentResource; accepts: PaymentRequirements[] };
export type Authorization = { from: Address; to: Address; value: string; validAfter: string; validBefore: string; nonce: Hex };
export type ExactPaymentPayload = { x402Version: 2; resource?: PaymentResource; accepted: PaymentRequirements; payload: { signature: Hex; authorization: Authorization } };
// The fallback when the facilitator cannot be used: a plain USD₮0 transfer, identified by its hash.
export type TransferPaymentPayload = { x402Version: 2; accepted: PaymentRequirements; payload: { transaction: Hash } };
export type PaymentPayload = ExactPaymentPayload | TransferPaymentPayload;

const hex = (bytes?: number) => z.string().regex(bytes ? new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`) : /^0x[0-9a-fA-F]+$/);
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const RequirementsSchema = z.object({
  scheme: z.literal("exact"),
  network: z.string(),
  asset: address,
  amount: z.string().regex(/^\d+$/),
  payTo: address,
  maxTimeoutSeconds: z.number(),
  extra: z.object({ name: z.string(), version: z.string() })
});
const ExactSchema = z.object({
  x402Version: z.literal(2),
  resource: z.object({ url: z.string(), description: z.string().optional(), mimeType: z.string().optional() }).optional(),
  accepted: RequirementsSchema,
  payload: z.object({
    signature: hex(),
    authorization: z.object({ from: address, to: address, value: z.string().regex(/^\d+$/), validAfter: z.string().regex(/^\d+$/), validBefore: z.string().regex(/^\d+$/), nonce: hex(32) })
  })
});
const TransferSchema = z.object({ x402Version: z.literal(2), accepted: RequirementsSchema, payload: z.object({ transaction: hex(32) }) });
export const PaymentPayloadSchema = z.union([ExactSchema, TransferSchema]);

export const isTransferPayment = (payment: PaymentPayload): payment is TransferPaymentPayload => "transaction" in payment.payload;

// What identifies a payment once: the EIP-3009 nonce, or the transfer's transaction hash.
export function paymentNonce(payment: PaymentPayload): string {
  return (isTransferPayment(payment) ? payment.payload.transaction : payment.payload.authorization.nonce).toLowerCase();
}

export function buildRequirements(p: { atomic: bigint; payTo: Address }): PaymentRequirements {
  return {
    scheme: "exact",
    network: X402_NETWORK,
    asset: XLAYER.usdt,
    amount: p.atomic.toString(),
    payTo: getAddress(p.payTo),
    maxTimeoutSeconds: PAYMENT_TIMEOUT_SECONDS,
    extra: { ...USDT0_DOMAIN }
  };
}

export function paymentRequired(p: { requirements: PaymentRequirements; orderId: string; baseUrl: string; description: string; error?: string }): PaymentRequired {
  return {
    x402Version: X402_VERSION,
    ...(p.error ? { error: p.error } : {}),
    resource: { url: p.baseUrl.replace(/\/+$/, "") + "/api/campaigns/" + p.orderId + "/pay", description: p.description, mimeType: "application/json" },
    accepts: [p.requirements]
  };
}

// The PAYMENT-SIGNATURE (or v1 X-PAYMENT) header: the payload as base64 JSON.
export function decodePaymentHeader(value: string): PaymentPayload {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(value.trim(), "base64").toString("utf8"));
  } catch {
    throw new HttpError(400, "The payment header is not base64 JSON.");
  }
  const parsed = PaymentPayloadSchema.safeParse(decoded);
  if (!parsed.success) throw new HttpError(400, "The payment header is not an x402 version 2 payment.");
  return parsed.data as PaymentPayload;
}
