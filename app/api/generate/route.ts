import { z } from "zod";
import { runEvidenceAgent } from "@/lib/agent/run-agent";
import { normalizeBrief } from "@/lib/brief";
import { brandDomain } from "@/lib/brand-model";
import { generateCampaign } from "@/lib/campaign/generate-campaign";
import { ensureCampaignSchema } from "@/lib/db";
import { isFirecrawlConfigured } from "@/lib/firecrawl";
import { createContentGenerationProvider } from "@/lib/provider";
import { sessionWallet } from "@/lib/auth/session";
import { studioGate } from "@/lib/studio";

export const maxDuration = 300;

function encodeEvent(event: string, data: unknown) {
  return new TextEncoder().encode("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
}

function inputErrorMessage(error: z.ZodError) {
  const field = String(error.issues[0]?.path[0] ?? "");
  if (field === "website") return "Enter a valid website URL.";
  if (field === "goal") return "Describe the campaign goal in at least five characters.";
  return error.issues[0]?.message ?? "Invalid campaign brief.";
}

// Streams one campaign's generation as server-sent events. The work itself lives in
// lib/campaign/generate-campaign.ts, shared with the order worker.
export async function POST(request: Request) {
  const refused = await studioGate(request);
  if (refused) return refused;
  // The gate let a signed-in wallet through; the campaign is saved as that wallet's.
  const ownerWallet = await sessionWallet(request);
  try {
    const input = normalizeBrief(await request.json());
    if (!isFirecrawlConfigured()) {
      throw new Error("FIRECRAWL_API_KEY is missing. Add it to .env.local and restart the server.");
    }
    const provider = createContentGenerationProvider();
    let cancelled = false;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: string, data: unknown) => {
          if (cancelled) return;
          try {
            controller.enqueue(encodeEvent(event, data));
          } catch {
            cancelled = true;
          }
        };

        send("ready", { stages: ["discovery", "agent", "foundation", "architecture", "execution", "editorial", "governance", "verification", "visuals"] });

        void (async () => {
          try {
            await ensureCampaignSchema();
            // The interactive stream gives the agent one attempt, as before; the order worker retries.
            await generateCampaign(
              { brief: input, scopeKey: brandDomain(input.website), limits: null, ownerWallet },
              { provider, runAgent: runEvidenceAgent, agentAttempts: 1, events: { stage: send } }
            );
          } catch (error) {
            const message = error instanceof Error ? error.message : "Unable to generate campaign pack.";
            console.error("Flusso campaign generation failed: " + message);
            send("error", { message });
          } finally {
            if (!cancelled) controller.close();
          }
        })();
      },
      cancel() {
        cancelled = true;
      }
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no"
      }
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return Response.json({ error: inputErrorMessage(error) }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : "Unable to generate campaign pack.";
    return Response.json({ error: message }, { status: 500 });
  }
}
