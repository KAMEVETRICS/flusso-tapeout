import assert from "node:assert/strict";
import test from "node:test";
import { generateCampaign } from "../lib/campaign/generate-campaign.ts";
import { PRESETS } from "../lib/circuit/rule.ts";
import { CHANGING_DETAIL } from "../lib/time-sensitive.ts";

const BRIEF = { website: "https://example.com", goal: "Launch the new feature", audience: "" };
const PLAN = { runId: "r1", decisions: [] };

function setup({ agentFailures = 0, agentAvailable = true, agentReachable = true } = {}) {
  const seen = { discoveries: 0, agentCalls: 0, sleeps: [], events: [], agentPlanGiven: undefined, saved: null, remembered: false, brandSaved: false };
  const pack = { brief: { brand: "Example", goal: BRIEF.goal }, visualBriefs: [], agentPlan: null };
  const deps = {
    provider: {
      async generateCampaignPack(brief, routing, performance, discovery, onStage) {
        seen.briefGiven = brief;
        seen.agentPlanGiven = discovery.agentPlan;
        onStage({ stage: "foundation" });
        return { ...pack, agentPlan: discovery.agentPlan };
      }
    },
    async runAgent() {
      seen.agentCalls++;
      if (seen.agentCalls <= agentFailures) throw new Error("zetaris down");
      return { plan: PLAN, remember: () => { seen.remembered = true; } };
    },
    agentAttempts: 3,
    sleep: async (ms) => { seen.sleeps.push(ms); },
    events: { stage: (name, data) => seen.events.push([name, data]) },
    io: {
      discover: async (brief) => {
        seen.discoveries++;
        return { brief: { ...brief, brand: "Example", platforms: [] }, inferredFields: [], sources: [], factSheet: { facts: [], gaps: [] } };
      },
      getBrandModel: async () => null,
      saveBrandModel: async () => { seen.brandSaved = true; },
      saveCampaign: async (p, id, workspaceId, ownerWallet) => { seen.saved = { id, p, workspaceId, ownerWallet }; return { id }; },
      updateCampaignPack: async () => {},
      renderVisuals: async (id, p) => { seen.rendered = true; return { pack: p }; },
      performanceContext: async () => ({}),
      routePrompts: () => ({}),
      agentAvailable: () => agentAvailable,
      reachAgent: async () => { if (!agentReachable) throw new Error("zetaris down"); },
      sampleMode: () => false,
      findSample: () => null
    }
  };
  return { seen, deps };
}

test("agent failing twice, then succeeding, uses its plan", async () => {
  const { seen, deps } = setup({ agentFailures: 2 });
  const result = await generateCampaign({ brief: BRIEF, scopeKey: "ws-1:example.com", campaignId: "8f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b" }, deps);
  assert.equal(seen.agentCalls, 3);
  assert.deepEqual(seen.sleeps, [5_000, 15_000]);
  assert.deepEqual(seen.agentPlanGiven, PLAN);
  assert.deepEqual(result.pack.agentPlan, PLAN);
  assert.equal(result.campaignId, "8f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b");
  assert.equal(seen.saved.id, "8f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b");
  assert.equal(seen.remembered, true);
  assert.deepEqual(seen.events.filter(([name]) => name === "agent").map(([, d]) => d.status), ["running", "failed", "running", "failed", "running", "done"]);
});

test("agent failing every attempt gives agentPlan null and still generates", async () => {
  const { seen, deps } = setup({ agentFailures: 99, agentReachable: false });
  const result = await generateCampaign({ brief: BRIEF, scopeKey: "example.com" }, deps);
  assert.equal(seen.agentCalls, 3);
  assert.equal(seen.agentPlanGiven, null);
  assert.equal(result.pack.agentPlan, null);
  assert.ok(result.campaignId, "a campaign id is assigned");
  assert.ok(seen.events.some(([name]) => name === "complete"));
});

test("an unconfigured agent is skipped without retries", async () => {
  const { seen, deps } = setup({ agentAvailable: false });
  await generateCampaign({ brief: BRIEF, scopeKey: "example.com" }, deps);
  assert.equal(seen.agentCalls, 0);
  assert.deepEqual(seen.sleeps, []);
  assert.equal(seen.events.find(([name]) => name === "agent")[1].status, "skipped");
});

// REPAIR regenerates a campaign only for the agent's plan, so it waits until the agent works again.
// REPAIR takes out the time-sensitive claims over the limit, which can leave a post with little to
// say. A test campaign was written with six of them under a limit of one.
test("the writer is told the publisher's limit on time-sensitive claims", async () => {
  const told = async (limits, restrictions) => {
    const { seen, deps } = setup({ agentAvailable: false });
    await generateCampaign({ brief: { ...BRIEF, restrictions }, scopeKey: "example.com", limits }, deps);
    return seen.briefGiven.restrictions;
  };
  const strict = (maxTimeSensitive) => ({ ...PRESETS.strict, maxTimeSensitive, requirePrimary: false });
  const one = await told(strict(1), "No emojis.");
  assert.match(one, /^No emojis\.\nUse at most 1 time-sensitive claim in the whole campaign\./, "the customer's own restrictions come first");
  assert.ok(one.includes(CHANGING_DETAIL));
  // A test campaign told only to avoid them dropped most of its other facts too (15 factual claims to 2).
  assert.match(one, /Facts about how the product works are not time-sensitive: use them\./);
  assert.match(await told(strict(2), ""), /^Use at most 2 time-sensitive claims in/);
  assert.match(await told(strict(0), ""), /^Use no time-sensitive claims in/);
  // An allowance left unused gave a campaign with no figures at all.
  assert.match(one, /Spend it on the most useful figure\./);
  assert.match(await told(strict(2), ""), /Spend them on the most useful figures\./);
  assert.doesNotMatch(await told(strict(0), ""), /Spend/);
  // With no limit, or no publisher (the studio), nothing is added.
  assert.equal(await told(strict("any"), "No emojis."), "No emojis.");
  assert.equal(await told(null, "No emojis."), "No emojis.");
});

// A paid campaign's images are made after its checks pass, from the briefs as REPAIR left them.
// Under Strict, claims backed only by other sites were stripped out, leaving 10 of 22 posts thin.
test("the writer is told when every claim needs the brand's own sources", async () => {
  const told = async (limits) => {
    const { seen, deps } = setup({ agentAvailable: false });
    await generateCampaign({ brief: { ...BRIEF, restrictions: "No emojis." }, scopeKey: "example.com", limits }, deps);
    return seen.briefGiven.restrictions;
  };
  const strict = await told(PRESETS.strict);
  assert.match(strict, /^No emojis\.\nEvery factual claim needs a primary source: one whose authority is first-party or user-supplied, or whose sourceType is primary-doc\./);
  assert.match(await told({ ...PRESETS.strict, maxTimeSensitive: 1 }), /time-sensitive claim in the whole campaign[^\n]*\nEvery factual claim needs a primary source/);
  assert.equal(await told(PRESETS.balanced), "No emojis.");
});

test("a publisher's campaign gets its images later; the studio's are made at once", async () => {
  const run = async (limits) => {
    const { seen, deps } = setup({ agentAvailable: false });
    await generateCampaign({ brief: { ...BRIEF, restrictions: "" }, scopeKey: "example.com", limits }, deps);
    return seen.rendered === true;
  };
  assert.equal(await run(PRESETS.strict), false);
  assert.equal(await run(null), true);
});

test("with requireAgent, nothing is spent while the agent can't be reached", async () => {
  const { seen, deps } = setup({ agentReachable: false });
  await assert.rejects(generateCampaign({ brief: BRIEF, scopeKey: "example.com", requireAgent: true }, deps), /zetaris down/);
  assert.equal(seen.discoveries, 0);
  assert.equal(seen.agentCalls, 0);
  assert.equal(seen.saved, null);
});

test("with requireAgent, a campaign is never written without the agent's plan", async () => {
  const { seen, deps } = setup({ agentFailures: 99 });
  await assert.rejects(generateCampaign({ brief: BRIEF, scopeKey: "example.com", requireAgent: true }, deps), /still has no plan/);
  assert.equal(seen.agentCalls, 3);
  assert.equal(seen.agentPlanGiven, undefined, "the campaign was not written");
  assert.equal(seen.saved, null);
});

test("with requireAgent, a working agent's plan is used", async () => {
  const { seen, deps } = setup({ agentFailures: 1 });
  const result = await generateCampaign({ brief: BRIEF, scopeKey: "example.com", requireAgent: true }, deps);
  assert.deepEqual(result.pack.agentPlan, PLAN);
  assert.deepEqual(seen.saved.p.agentPlan, PLAN);
});

test("a studio campaign is saved with the wallet that generated it", async () => {
  const { seen, deps } = setup({});
  await generateCampaign({ brief: BRIEF, scopeKey: "example.com", limits: null, ownerWallet: "0x00000000000000000000000000000000000000a1" }, deps);
  assert.equal(seen.saved.workspaceId, null);
  assert.equal(seen.saved.ownerWallet, "0x00000000000000000000000000000000000000a1");
});
