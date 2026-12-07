import { z } from "zod";
import { requireWallet } from "@/lib/accounts/guard";
import { ensureAccountSchema } from "@/lib/accounts/schema";
import { providerGenerator } from "@/lib/agent/generator";
import { silentTracer } from "@/lib/agent/trace";
import { errorResponse, readJson } from "@/lib/http";
import { textProvider } from "@/lib/model-provider";
import { QUOTAS, takeQuota } from "@/lib/quota";
import { limitsFromEnglish } from "@/lib/rules/from-english";
import { previewLimits } from "@/lib/rules/preview";

// Suggests limits from a sentence, with their preview. It spends model credits, so it needs sign-in and
// counts against a daily quota per wallet and for everyone.
export async function POST(request: Request) {
  try {
    await ensureAccountSchema();
    const wallet = await requireWallet(request);
    await takeQuota("rules-from-english", wallet, QUOTAS.rulesFromEnglish);
    const { text } = z.object({ text: z.string() }).parse(await readJson(request));
    const limits = await limitsFromEnglish(text, providerGenerator(textProvider(), silentTracer));
    return Response.json({ limits, preview: previewLimits(limits) });
  } catch (error) {
    return errorResponse(error);
  }
}
