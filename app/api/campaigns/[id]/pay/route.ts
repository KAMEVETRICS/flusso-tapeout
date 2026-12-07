import { Buffer } from "node:buffer";
import { requireAccess } from "@/lib/accounts/guard";
import { ensureAccountSchema } from "@/lib/accounts/schema";
import { appUrl } from "@/lib/app-url";
import { errorResponse, HttpError, jsonResponse, readJson } from "@/lib/http";
import { facilitatorFromEnv } from "@/lib/payments/facilitator";
import { requireOrder, submitPayment } from "@/lib/payments/orders";
import { decodePaymentHeader, PaymentPayloadSchema, paymentRequired, type PaymentPayload } from "@/lib/payments/x402";

// Settling waits for X Layer, so this can take a little while.
export const maxDuration = 120;

// The payment arrives as { payment } in the body, or as an x402 PAYMENT-SIGNATURE (or v1 X-PAYMENT) header.
async function paymentFrom(request: Request): Promise<PaymentPayload | null> {
  const header = request.headers.get("payment-signature") ?? request.headers.get("x-payment");
  if (header) return decodePaymentHeader(header);
  // No body, or not JSON: the caller is asking what to pay. Too large is still refused.
  const body = await readJson(request).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 413) throw error;
    return null;
  }) as { payment?: unknown } | null;
  return body?.payment ? (PaymentPayloadSchema.parse(body.payment) as PaymentPayload) : null;
}

// Step 2 of a campaign: one payment for exactly the quoted fee. The campaign starts once it has settled.
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    await ensureAccountSchema();
    const order = await requireOrder(id);
    await requireAccess(request, order.workspaceId, "run_campaigns");
    const payment = await paymentFrom(request);
    if (!payment) {
      const required = paymentRequired({ requirements: order.requirements, orderId: id, baseUrl: appUrl().origin, description: "Flusso campaign for " + order.subject, error: "Payment required" });
      return jsonResponse(required, { status: 402, headers: { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(required)).toString("base64") } });
    }
    return jsonResponse(await submitPayment(id, payment, facilitatorFromEnv()));
  } catch (error) {
    return errorResponse(error);
  }
}
