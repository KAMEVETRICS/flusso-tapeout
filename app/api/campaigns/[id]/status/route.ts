import { formatUnits } from "viem";
import { requireAccess } from "@/lib/accounts/guard";
import { ensureAccountSchema } from "@/lib/accounts/schema";
import { xLayerPublicClient } from "@/lib/chain/xlayer";
import { errorResponse, jsonResponse } from "@/lib/http";
import { loadChecks } from "@/lib/jobs/checks-store";
import { customerError } from "@/lib/payments/customer-error";
import { transferFacilitator } from "@/lib/payments/facilitator";
import { openQuote } from "@/lib/payments/open-quote";
import { confirmSettlement, requireOrder, usdtAuthorizationOutcome } from "@/lib/payments/orders";
import { USDT_DECIMALS } from "@/lib/payments/pricing";

// The campaign's order, for its own workspace. A payment still settling is checked on chain first.
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    await ensureAccountSchema();
    let order = await requireOrder(id);
    await requireAccess(request, order.workspaceId, "view");
    if (order.status === "settling") {
      await confirmSettlement(id, { authorizationOutcome: usdtAuthorizationOutcome(xLayerPublicClient()), verifyTransfer: (payment, requirements) => transferFacilitator().verify(payment, requirements), now: () => new Date() });
      order = await requireOrder(id);
    }
    return jsonResponse({
      id: order.id,
      status: order.status,
      subject: order.subject,
      publisherId: order.publisherId,
      usdt: formatUnits(order.feeAtomic, USDT_DECIMALS),
      payer: order.payer,
      paymentTx: order.paymentTx,
      refundTx: order.refundTx,
      receiptUrl: order.receiptUrl,
      error: customerError(order),
      // While the order is unpaid: what the page needs to pay it, or that its quote has expired.
      quote: openQuote(order),
      createdAt: order.createdAt.toISOString(),
      // The circuit checks so far: inputs, decision, and what Flusso did after each one.
      checks: await loadChecks(id)
    });
  } catch (error) {
    return errorResponse(error);
  }
}
