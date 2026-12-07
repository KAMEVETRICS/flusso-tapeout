import { z } from "zod";
import { logActivity } from "@/lib/accounts/store";
import { errorResponse, jsonResponse, readJson } from "@/lib/http";
import { requirePublisherAccess } from "@/lib/publishers/access";
import { confirmWithdraw, withdrawTypedData } from "@/lib/publishers/store";

type Context = { params: Promise<{ id: string }> };

const WithdrawSchema = z.object({
  deadline: z.string().regex(/^\d+$/, "must be a Unix time"),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/, "must be a hex signature")
});

// The WithdrawCircuit typed data for the authority to sign: it hands the circuit and site to them.
export async function GET(request: Request, context: Context) {
  try {
    const { publisher } = await requirePublisherAccess(request, (await context.params).id, "manage_publishers");
    return jsonResponse(await withdrawTypedData(publisher.id));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const { publisher, wallet } = await requirePublisherAccess(request, (await context.params).id, "manage_publishers");
    const body = WithdrawSchema.parse(await readJson(request));
    const txHash = await confirmWithdraw(publisher.id, BigInt(body.deadline), body.signature as `0x${string}`);
    await logActivity(publisher.workspaceId, wallet, "publisher.withdrawn", { publisherId: publisher.id, txHash });
    return jsonResponse({ txHash });
  } catch (error) {
    return errorResponse(error);
  }
}
