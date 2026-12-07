import process from "node:process";
import type { Address } from "viem";
import { ensureAccountSchema } from "@/lib/accounts/schema";
import { providerGenerator } from "@/lib/agent/generator";
import { silentTracer } from "@/lib/agent/trace";
import { sessionWallet } from "@/lib/auth/session";
import { chainConfig } from "@/lib/chain/runtime";
import { getDatabase } from "@/lib/db";
import { errorResponse } from "@/lib/http";
import { secondModelProvider } from "@/lib/model-provider";
import { payToAddress } from "@/lib/payments/orders";
import { QUOTAS, takeQuota } from "@/lib/quota";
import { liveVerifyChain } from "@/lib/verify/live-chain";
import { verifyReceipt } from "@/lib/verify/verify-receipt";

// Reads on X Layer and, on request, every source page.
export const maxDuration = 60;

function flussoIdentity(): { processor: Address; operator: Address } | null {
  try {
    return { processor: chainConfig().processor, operator: payToAddress() };
  } catch {
    return null;
  }
}

// The seal transaction Flusso recorded for a campaign. The id comes from the page being checked, so it
// is only looked up when it is a UUID; without a record the verifier searches the chain instead.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function sealTxOf(campaignId: string): Promise<string | null> {
  if (!UUID.test(campaignId)) return null;
  try {
    await ensureAccountSchema();
    const rows = await getDatabase()`SELECT receipt_seal_tx FROM campaign_orders WHERE id = ${campaignId}` as Array<{ receipt_seal_tx: string | null }>;
    return rows[0]?.receipt_seal_tx ?? null;
  } catch {
    return null;
  }
}

// Public: anyone can verify any receipt. Rechecking sources with the second model spends model credits,
// so it runs only for a signed-in wallet, within a daily quota per wallet and for everyone.
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const recheckSources = params.get("sources") === "1";
    let wallet: string | null = null;
    if (recheckSources && process.env.SECOND_MODEL?.trim()) {
      wallet = await ensureAccountSchema().then(() => sessionWallet(request)).catch(() => null);
      if (wallet) await takeQuota("verify-sources", wallet, QUOTAS.verifySources);
    }
    const report = await verifyReceipt(params.get("url") ?? "", {
      fetch,
      chain: liveVerifyChain(),
      generate: wallet ? providerGenerator(secondModelProvider(), silentTracer) : undefined,
      recheckSources,
      flusso: flussoIdentity(),
      sealTxOf
    });
    return Response.json(report);
  } catch (error) {
    return errorResponse(error);
  }
}
