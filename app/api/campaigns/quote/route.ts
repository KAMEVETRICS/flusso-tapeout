import { z } from "zod";
import { requireAccess } from "@/lib/accounts/guard";
import { ensureAccountSchema } from "@/lib/accounts/schema";
import { appUrl } from "@/lib/app-url";
import { errorResponse, jsonResponse, readJson } from "@/lib/http";
import { browserPaymentMode } from "@/lib/payments/open-quote";
import { createQuote } from "@/lib/payments/orders";
import { paymentRequired } from "@/lib/payments/x402";

const QuoteSchema = z.object({
  workspaceId: z.string().min(1),
  publisherId: z.string().min(1),
  subject: z.string().max(120).default(""),
  brief: z.unknown()
});

// Step 1 of a campaign: the fee and the exact payment to sign. Valid for 15 minutes.
export async function POST(request: Request) {
  try {
    const body = QuoteSchema.parse(await readJson(request));
    await ensureAccountSchema();
    const { wallet } = await requireAccess(request, body.workspaceId, "run_campaigns");
    const baseUrl = appUrl().origin;
    const quote = await createQuote({ workspaceId: body.workspaceId, publisherId: body.publisherId, subject: body.subject, brief: body.brief, submittedBy: wallet, baseUrl });
    const required = paymentRequired({ requirements: quote.requirements, orderId: quote.orderId, baseUrl, description: "Flusso campaign for " + (body.subject || "your publisher") });
    return jsonResponse({ ...quote, paymentRequired: required, paymentMode: browserPaymentMode() }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
