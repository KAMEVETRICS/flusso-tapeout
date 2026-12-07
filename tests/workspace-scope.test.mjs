import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { URL } from "node:url";
import { useTestDatabase } from "./helpers/test-database.mjs";

let database;
before(async () => { database = await useTestDatabase(); });
after(async () => { await database.close(); });

const zetarisResult = (sql) => ({ queryId: "q", sql, headers: [], rows: [], total: 0, timeUsedMs: 1 });

test("two workspaces with the same domain get different brand models", async () => {
  const { emptyBrandModel, getBrandModel, saveBrandModel } = await import("../lib/brand-model.ts");
  const { scopeKey } = await import("../lib/accounts/scope.ts");
  assert.equal(scopeKey("ws-a", "allbirds.com"), "ws-a:allbirds.com");
  await saveBrandModel(scopeKey("ws-a", "allbirds.com"), { ...emptyBrandModel("allbirds.com"), brand: "Allbirds", campaignCount: 1 });
  await saveBrandModel(scopeKey("ws-b", "allbirds.com"), { ...emptyBrandModel("allbirds.com"), brand: "Allbirds", campaignCount: 7 });
  assert.equal((await getBrandModel(scopeKey("ws-a", "allbirds.com"))).campaignCount, 1);
  assert.equal((await getBrandModel(scopeKey("ws-b", "allbirds.com"))).campaignCount, 7);
  assert.equal((await getBrandModel(scopeKey("ws-a", "allbirds.com"))).domain, "allbirds.com");
  assert.equal(await getBrandModel("allbirds.com"), null, "unscoped memory is kept apart");
});

// The live Zetaris views stay as they are: the agent's queries are limited to the campaign IDs of
// the workspace, which Flusso reads from its own database before each run.
test("evidence tool SQL is limited to the workspace's own campaigns", async () => {
  const { runEvidenceTool } = await import("../lib/agent/evidence-tools.ts");
  const seen = [];
  const run = async (sql) => { seen.push(sql); return zetarisResult(sql); };
  const ctx = { domain: "allbirds.com", brand: "Allbirds", runTag: "t", now: new Date(), campaignIds: ["c-1", "c-2"] };
  for (const tool of ["campaign_history", "claim_risk", "unsupported_claims", "performance", "prior_evidence"]) {
    seen.length = 0;
    await runEvidenceTool(run, { tool, terms: ["foam"] }, ctx);
    assert.equal(seen.length, 1, tool);
    assert.ok(seen[0].includes("campaign_id IN ('c-1', 'c-2')"), tool + ": " + seen[0]);
    assert.ok(seen[0].includes("'allbirds.com'"), tool);
  }
  seen.length = 0;
  await runEvidenceTool(run, { tool: "campaign_history" }, { ...ctx, campaignIds: [] });
  assert.match(seen[0], /1 = 0/, "a workspace with no campaigns yet sees no history");
  seen.length = 0;
  await runEvidenceTool(run, { tool: "campaign_history" }, { domain: "allbirds.com", brand: "Allbirds", runTag: "t", now: new Date() });
  assert.match(seen[0], /1 = 0/, "a run that was given no campaign list sees no history, never everyone's");
  seen.length = 0;
  const { sqlString } = await import("../lib/agent/zetaris.ts");
  const hostile = "x' OR '1'='1";
  await runEvidenceTool(run, { tool: "claim_risk", terms: [] }, { ...ctx, campaignIds: [hostile] });
  assert.ok(seen[0].includes("campaign_id IN (" + sqlString(hostile) + ")"), "a campaign id is quoted like any other value");
  assert.equal(seen[0].includes("IN ('x' OR"), false);
  seen.length = 0;
  await runEvidenceTool(run, { tool: "claim_risk_baseline" }, ctx);
  assert.equal(seen[0].includes("campaign_id IN"), false, "the baseline is Flusso-wide counts by claim kind");
});

test("the Zetaris catalog is unchanged, so the live setup needs no re-apply", async () => {
  const { DATASOURCE_VIEWS, USL_TABLES } = await import("../lib/agent/zetaris-catalog.ts");
  for (const view of DATASOURCE_VIEWS) assert.equal(/workspace_id/.test(view.sql), false, view.name);
  for (const table of USL_TABLES) assert.equal(table.columns.some(([name]) => name === "workspace_id"), false, table.table);
});

test("a run's campaign list holds only its workspace's campaigns, newest first", async () => {
  const { saveCampaign, campaignIdsInScope } = await import("../lib/campaign-store.ts");
  const { readFileSync } = await import("node:fs");
  const { pack } = JSON.parse(readFileSync(new URL("../output_examples/campaigns/allbirds-nightshift.json", import.meta.url), "utf8"));
  await saveCampaign(pack, "11111111-1111-4111-8111-111111111111", "ws-scope-a");
  await saveCampaign(pack, "22222222-2222-4222-8222-222222222222", "ws-scope-b");
  await saveCampaign(pack, "33333333-3333-4333-8333-333333333333", "ws-scope-a");
  await saveCampaign(pack, "44444444-4444-4444-8444-444444444444", null);
  await database.sql`UPDATE campaign_runs SET created_at = now() + interval '1 minute' WHERE id = '33333333-3333-4333-8333-333333333333'`;
  assert.deepEqual(await campaignIdsInScope("ws-scope-a"), ["33333333-3333-4333-8333-333333333333", "11111111-1111-4111-8111-111111111111"]);
  assert.deepEqual(await campaignIdsInScope("ws-scope-b"), ["22222222-2222-4222-8222-222222222222"]);
  assert.ok((await campaignIdsInScope(null)).includes("44444444-4444-4444-8444-444444444444"));
  assert.equal((await campaignIdsInScope(null)).includes("11111111-1111-4111-8111-111111111111"), false, "unscoped runs never see workspace campaigns");
  assert.deepEqual(await campaignIdsInScope("ws-empty"), []);
});

test("agent memory lives in a per-workspace directory", async () => {
  const { agentMemoryDirectory } = await import("../lib/agent/run-agent.ts");
  assert.equal(agentMemoryDirectory("state", "3f6c1a2b-0d4e-4f5a-9b8c-7d6e5f4a3b2c"), path.join("state", "hmem", "3f6c1a2b-0d4e-4f5a-9b8c-7d6e5f4a3b2c"));
  assert.equal(agentMemoryDirectory("state", null), path.join("state", "hmem"), "unscoped runs keep the shared directory");
  assert.throws(() => agentMemoryDirectory("state", "../other"), /workspace/);
});

test("campaign generation passes the workspace through", async () => {
  const { generateCampaign } = await import("../lib/campaign/generate-campaign.ts");
  const { readFileSync } = await import("node:fs");
  const seen = {};
  // A real campaign, so learning brand memory from it runs for real.
  const { pack } = JSON.parse(readFileSync(new URL("../output_examples/campaigns/allbirds-nightshift.json", import.meta.url), "utf8"));
  await generateCampaign({ brief: { website: "https://example.com", goal: "Launch the new feature", audience: "" }, scopeKey: "ws-a:example.com", workspaceId: "ws-a" }, {
    provider: { async generateCampaignPack() { return pack; } },
    async runAgent(input) { seen.agentWorkspace = input.workspaceId; return { plan: { runId: "r", decisions: [] }, remember() {} }; },
    agentAttempts: 1,
    io: {
      discover: async (brief) => ({ brief: { ...brief, brand: "Example", platforms: [] }, inferredFields: [], sources: [], factSheet: { facts: [], gaps: [] } }),
      getBrandModel: async (key) => { seen.readKey = key; return null; },
      saveBrandModel: async (key) => { seen.savedKey = key; },
      saveCampaign: async (_pack, id, workspaceId) => { seen.campaignWorkspace = workspaceId; return { id }; },
      updateCampaignPack: async () => {},
      renderVisuals: async (_id, p) => ({ pack: p }),
      performanceContext: async (_brand, _goal, workspaceId) => { seen.performanceWorkspace = workspaceId; return {}; },
      routePrompts: () => ({}),
      agentAvailable: () => true,
      sampleMode: () => false,
      findSample: () => null
    }
  });
  assert.deepEqual(seen, { readKey: "ws-a:example.com", agentWorkspace: "ws-a", performanceWorkspace: "ws-a", campaignWorkspace: "ws-a", savedKey: "ws-a:example.com" });
});

test("saved campaigns record their workspace", async () => {
  const { saveCampaign } = await import("../lib/campaign-store.ts");
  const { readFileSync } = await import("node:fs");
  const { pack } = JSON.parse(readFileSync(new URL("../output_examples/campaigns/allbirds-nightshift.json", import.meta.url), "utf8"));
  const { id } = await saveCampaign(pack, "0f6b1c2d-3e4f-4071-8293-a4b5c6d7e8f9", "ws-a");
  const rows = await database.sql`SELECT workspace_id FROM campaign_runs WHERE id = ${id}`;
  assert.equal(rows[0].workspace_id, "ws-a");
});
