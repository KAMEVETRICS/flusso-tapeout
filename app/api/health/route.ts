import { zetarisConfigFromEnv } from "@/lib/agent/zetaris";
import { ensureCampaignSchema, isDatabaseConfigured } from "@/lib/db";
import { isFirecrawlConfigured } from "@/lib/firecrawl";
import { isTextProviderConfigured } from "@/lib/model-provider";
import { isOpenRouterConfigured } from "@/lib/openrouter";

export const dynamic = "force-dynamic";

// Reports configuration readiness without spending model or crawl credits.
export async function GET() {
  const checks = {
    textProvider: isTextProviderConfigured(),
    firecrawl: isFirecrawlConfigured(),
    database: isDatabaseConfigured()
  };
  const providers = {
    openrouter: isOpenRouterConfigured() ? "configured" : "not configured",
    zetaris: zetarisConfigFromEnv() ? "configured" : "not configured"
  };

  if (checks.database) {
    try {
      await ensureCampaignSchema();
    } catch (error) {
      console.error(error);
      return Response.json({ status: "error", checks, providers, error: "Database check failed." }, { status: 503 });
    }
  }

  const ready = Object.values(checks).every(Boolean);
  return Response.json({ status: ready ? "ready" : "incomplete", checks, providers }, { status: ready ? 200 : 503 });
}
