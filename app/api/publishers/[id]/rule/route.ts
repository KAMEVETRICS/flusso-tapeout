import { z } from "zod";
import { logActivity } from "@/lib/accounts/store";
import { RuleLimitsSchema } from "@/lib/circuit/rule";
import { errorResponse, jsonResponse, readJson } from "@/lib/http";
import { requirePublisherAccess } from "@/lib/publishers/access";
import { confirmRuleChange, setLimits } from "@/lib/publishers/store";

type Context = { params: Promise<{ id: string }> };
// A new rule circuit is minted and taped out on X Layer before the answer comes back.
export const maxDuration = 300;

const ConfirmSchema = z.object({
  circuitId: z.string().regex(/^\d+$/, "must be a circuit number"),
  deadline: z.string().regex(/^\d+$/, "must be a Unix time"),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/, "must be a hex signature")
});

// Set new limits. Once the publisher is on X Layer, the answer carries the SetRule typed data for the
// authority's wallet to sign, with numbers as decimal strings.
export async function PUT(request: Request, context: Context) {
  try {
    const { publisher, wallet } = await requirePublisherAccess(request, (await context.params).id, "set_rules");
    const { limits } = z.object({ limits: RuleLimitsSchema }).parse(await readJson(request));
    const result = await setLimits(publisher.id, limits);
    await logActivity(publisher.workspaceId, wallet, result.pendingRule ? "rule.change_requested" : "rule.updated", {
      publisherId: publisher.id,
      limits,
      circuitId: result.pendingRule ? result.pendingRule.circuitId.toString() : null
    });
    return jsonResponse(result);
  } catch (error) {
    return errorResponse(error);
  }
}

// Relay the authority's SetRule signature; the new limits take effect once it lands.
export async function POST(request: Request, context: Context) {
  try {
    const { publisher, wallet } = await requirePublisherAccess(request, (await context.params).id, "set_rules");
    const body = ConfirmSchema.parse(await readJson(request));
    const txHash = await confirmRuleChange(publisher.id, BigInt(body.circuitId), BigInt(body.deadline), body.signature as `0x${string}`);
    await logActivity(publisher.workspaceId, wallet, "rule.changed", { publisherId: publisher.id, circuitId: body.circuitId, txHash });
    return jsonResponse({ txHash });
  } catch (error) {
    return errorResponse(error);
  }
}
