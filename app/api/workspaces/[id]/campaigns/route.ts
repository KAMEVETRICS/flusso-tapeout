import { formatUnits } from "viem";
import { requireAccess } from "@/lib/accounts/guard";
import { ensureAccountSchema } from "@/lib/accounts/schema";
import { errorResponse, jsonResponse } from "@/lib/http";
import { quoteExpired } from "@/lib/payments/open-quote";
import { listOrders } from "@/lib/payments/orders";
import { USDT_DECIMALS } from "@/lib/payments/pricing";

// The workspace's campaigns, newest first.
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    await ensureAccountSchema();
    await requireAccess(request, id, "view");
    const orders = await listOrders(id);
    return jsonResponse({
      campaigns: orders.map((order) => ({ id: order.id, subject: order.subject, status: order.status, quoteExpired: order.status === "quoted" && quoteExpired(order.createdAt), usdt: formatUnits(order.feeAtomic, USDT_DECIMALS), receiptUrl: order.receiptUrl, createdAt: order.createdAt.toISOString() }))
    });
  } catch (error) {
    return errorResponse(error);
  }
}
