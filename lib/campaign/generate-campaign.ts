// One campaign, from brief to saved pack: discovery, the evidence agent (with retries), the
// generation pipeline, saving, visuals, and brand memory. Called by the /api/generate stream, by the
// order worker, and by REPAIR when the agent has to be rerun. I/O is injectable for tests.
import { randomUUID } from "node:crypto";
import { findSampleFixture, isSampleMode, runEvidenceAgent, sampleMatchesInput, type AgentRun, type SampleFixture } from "../agent/run-agent";
import { createZetarisRunner, zetarisConfigFromEnv } from "../agent/zetaris";
import { brandDomain, emptyBrandModel, getBrandModel, learnFromCampaign, saveBrandModel, type BrandModel } from "../brand-model";
import { saveCampaign, updateCampaignPack } from "../campaign-store";
import { discoverBrief, type DiscoveryResult } from "../discovery";
import { getPerformanceContextForBrand } from "../performance-store";
import { routePromptLibrary } from "../prompt-library";
import type { ContentGenerationProvider } from "../provider";
import type { BriefInput, DeliveryPack, ProjectBrief } from "../schemas";
import type { RuleLimits } from "../circuit/rule";
import { writingRules } from "../time-sensitive";
import { renderCampaignVisuals } from "../visual-rendering";

// scopeKey keys brand memory ("<workspaceId>:<domain>", or the bare domain when unscoped); workspaceId
// scopes the agent's memory and history and is saved with the campaign (null when unscoped).
// requireAgent fails, instead of writing the campaign without the agent's plan. REPAIR sets it: it
// regenerates only to get that plan, so the worker tries again later, once the agent works (spec §8).
// limits: the publisher's, or null for the studio, which has no publisher.
export type GenerateInput = { brief: BriefInput; scopeKey: string; limits: RuleLimits | null; workspaceId?: string | null; ownerWallet?: string | null; campaignId?: string; requireAgent?: boolean };
// Receives the same events the /api/generate stream sends (discovery, agent, stage, visuals, visual, complete).
export type GenerateEvents = { stage?(name: string, data: unknown): void };

export type GenerateIo = {
  discover: (brief: BriefInput, provider: ContentGenerationProvider, memory: BrandModel | null) => Promise<DiscoveryResult>;
  getBrandModel: (scopeKey: string) => Promise<BrandModel | null>;
  saveBrandModel: (scopeKey: string, model: BrandModel) => Promise<unknown>;
  saveCampaign: (pack: DeliveryPack, id: string, workspaceId: string | null, ownerWallet: string | null) => Promise<{ id: string }>;
  updateCampaignPack: (id: string, pack: DeliveryPack) => Promise<unknown>;
  renderVisuals: (id: string, pack: DeliveryPack, onVisual: (outcome: unknown) => void) => Promise<{ pack: DeliveryPack }>;
  performanceContext: (brand: string, goal: string, workspaceId: string | null) => ReturnType<typeof getPerformanceContextForBrand>;
  routePrompts: (brief: ProjectBrief) => ReturnType<typeof routePromptLibrary>;
  agentAvailable: () => boolean;
  // One cheap query, so requireAgent spends nothing on discovery while Zetaris is down.
  reachAgent: () => Promise<unknown>;
  sampleMode: () => boolean;
  findSample: (domain: string) => SampleFixture | null;
};

export type GenerateDeps = {
  provider: ContentGenerationProvider;
  runAgent: typeof runEvidenceAgent;
  agentAttempts: number;
  sleep?: (ms: number) => Promise<void>;
  events?: GenerateEvents;
  io?: Partial<GenerateIo>;
};

// Waits between agent attempts (spec §6.12): 5 s, then 15 s.
const AGENT_BACKOFF_MS = [5_000, 15_000];

const defaultIo: GenerateIo = {
  discover: discoverBrief as GenerateIo["discover"],
  getBrandModel,
  saveBrandModel,
  saveCampaign: async (pack, id, workspaceId, ownerWallet) => saveCampaign(pack, id, workspaceId, ownerWallet),
  updateCampaignPack,
  renderVisuals: renderCampaignVisuals as GenerateIo["renderVisuals"],
  performanceContext: getPerformanceContextForBrand,
  routePrompts: (brief) => routePromptLibrary(brief),
  agentAvailable: () => Boolean(zetarisConfigFromEnv()),
  reachAgent: async () => {
    const config = zetarisConfigFromEnv();
    if (!config) throw new Error("Zetaris is not configured.");
    return createZetarisRunner(config)("SELECT 1", { limit: 1, purpose: "availability" });
  },
  sampleMode: () => isSampleMode(),
  findSample: (domain) => findSampleFixture(domain)
};

async function runAgentWithRetries(discovery: DiscoveryResult, domain: string, workspaceId: string | null, deps: GenerateDeps, io: GenerateIo, emit: (name: string, data: unknown) => void): Promise<AgentRun | null> {
  const sample = io.sampleMode() ? io.findSample(domain) : null;
  if (io.sampleMode() && !sample) {
    emit("agent", { status: "skipped", message: "SAMPLE_MODE has no recorded agent run for " + domain + "." });
    return null;
  }
  if (sample && !sampleMatchesInput(sample, discovery.brief.goal, discovery.factSheet)) {
    emit("agent", { status: "skipped", message: "SAMPLE_MODE: the recorded run for " + domain + " was made for a different goal or fact sheet." });
    return null;
  }
  if (!sample && !io.agentAvailable()) {
    emit("agent", { status: "skipped", message: "Zetaris is not configured (ZETARIS_REST_URL, ZETARIS_API_KEY)." });
    return null;
  }
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 1; attempt <= deps.agentAttempts; attempt++) {
    emit("agent", { status: "running", attempt });
    try {
      const run = await deps.runAgent(
        { brief: discovery.brief, domain, workspaceId, factSheet: discovery.factSheet, sources: discovery.sources },
        { runId: (sample ? "sample-" : "live-") + randomUUID(), sample }
      );
      emit("agent", { status: "done", plan: run.plan });
      return run;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      emit("agent", { status: "failed", attempt, message: "Evidence agent failed: " + message });
      if (attempt < deps.agentAttempts) await sleep(AGENT_BACKOFF_MS[attempt - 1] ?? AGENT_BACKOFF_MS[AGENT_BACKOFF_MS.length - 1]);
    }
  }
  return null; // generate without a plan; the "agent missing" check input lets the publisher's rule decide
}

export async function generateCampaign(input: GenerateInput, deps: GenerateDeps): Promise<{ pack: DeliveryPack; campaignId: string }> {
  const io: GenerateIo = { ...defaultIo, ...deps.io };
  const emit = (name: string, data: unknown) => deps.events?.stage?.(name, data);
  const domain = brandDomain(input.brief.website);
  const workspaceId = input.workspaceId ?? null;

  if (input.requireAgent) await io.reachAgent();
  const memory = await io.getBrandModel(input.scopeKey);
  const brief = input.limits ? { ...input.brief, restrictions: writingRules(input.brief.restrictions, input.limits) } : input.brief;
  const discovery = await io.discover(brief, deps.provider, memory);
  emit("discovery", {
    brief: discovery.brief,
    inferredFields: discovery.inferredFields,
    sourceCount: discovery.sources.filter((source) => source.fetchStatus === "fetched").length,
    factCount: discovery.factSheet.facts.length,
    factGaps: discovery.factSheet.gaps
  });

  const agent = await runAgentWithRetries(discovery, domain, workspaceId, deps, io, emit);
  if (input.requireAgent && !agent) throw new Error("The evidence agent still has no plan, so the campaign was not regenerated.");
  const pack = await deps.provider.generateCampaignPack(
    discovery.brief,
    io.routePrompts(discovery.brief),
    await io.performanceContext(discovery.brief.brand, discovery.brief.goal, workspaceId),
    { ...discovery, agentPlan: agent?.plan ?? null },
    (stage) => emit("stage", stage)
  );

  const campaign = await io.saveCampaign(pack, input.campaignId ?? randomUUID(), workspaceId, input.ownerWallet ?? null);
  // Images are stored against the saved campaign, so they render after the save. A publisher's campaign
  // gets them once its checks pass, from the briefs as REPAIR and STRIP left them.
  let rendered = { pack };
  if (!input.limits) {
    emit("visuals", { total: pack.visualBriefs.length });
    rendered = await io.renderVisuals(campaign.id, pack, (outcome) => emit("visual", outcome));
    await io.updateCampaignPack(campaign.id, rendered.pack);
  }

  // Brand memory makes the next campaign faster and consistent; failing to save it never loses the campaign.
  try {
    await io.saveBrandModel(input.scopeKey, learnFromCampaign(memory ?? emptyBrandModel(domain), rendered.pack, new Date().toISOString()));
  } catch (error) {
    console.error("Flusso brand model save failed: " + (error instanceof Error ? error.message : String(error)));
  }
  // H-MEM learns which claims failed and which decisions held, for the next campaign.
  try {
    agent?.remember(campaign.id, rendered.pack);
  } catch (error) {
    console.error("Flusso H-MEM update failed: " + (error instanceof Error ? error.message : String(error)));
  }
  emit("complete", { pack: rendered.pack, campaignId: campaign.id });
  return { pack: rendered.pack, campaignId: campaign.id };
}
