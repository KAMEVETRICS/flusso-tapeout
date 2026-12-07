/* global Request */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { after, before, test } from "node:test";
import { useTestDatabase } from "./helpers/test-database.mjs";

// Hardhat's public test key #3 stands in for the operator wallet, which receives payments.
process.env.OPERATOR_PRIVATE_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";
process.env.PUBLIC_BASE_URL = "https://flusso.example";

let database;
before(async () => {
  database = await useTestDatabase();
  await (await import("../lib/accounts/schema.ts")).ensureAccountSchema();
});
after(async () => { await database.close(); });

const { pack } = JSON.parse(readFileSync(new URL("../output_examples/campaigns/allbirds-nightshift.json", import.meta.url), "utf8"));
const statusOf = async (promise) => {
  try {
    await promise;
    return 200;
  } catch (error) {
    return error.status ?? error.message;
  }
};

test("the free studio is off in production unless FLUSSO_STUDIO=on", async () => {
  const { studioEnabled } = await import("../lib/studio.ts");
  assert.equal(studioEnabled({ NODE_ENV: "production" }), false);
  assert.equal(studioEnabled({ NODE_ENV: "production", FLUSSO_STUDIO: "on" }), true);
  assert.equal(studioEnabled({ NODE_ENV: "development" }), true);
  assert.equal(studioEnabled({ NODE_ENV: "development", FLUSSO_STUDIO: "off" }), false);
  assert.equal(studioEnabled({}), true, "development by default");
});

// The studio spends model, crawl and image money with no payment, so even where it is on, only a
// signed-in wallet may use it.
test("the studio answers only a signed-in wallet, and only while it is on", async () => {
  const { studioGate } = await import("../lib/studio.ts");
  const request = new Request("https://flusso.example/api/generate", { method: "POST" });
  const wallet = "0x00000000000000000000000000000000000000a1";
  const gate = (enabled, signedIn) => studioGate(request, { enabled: () => enabled, session: async () => (signedIn ? wallet : null) });
  assert.equal((await gate(false, true))?.status, 404, "off: as if it did not exist");
  const anonymous = await gate(true, false);
  assert.equal(anonymous?.status, 401);
  assert.match((await anonymous.json()).error, /Sign in with your wallet/);
  assert.equal(await gate(true, true), null, "a signed-in wallet goes through");
});

test("a paid campaign opens only to its workspace's members, once its order has finished", async () => {
  const { requireCampaignAccess } = await import("../lib/campaign-access.ts");
  const member = "0x00000000000000000000000000000000000000a1";
  const scopes = {
    studio: { workspaceId: null, orderStatus: null, ownerWallet: member },
    ownerless: { workspaceId: null, orderStatus: null, ownerWallet: null },
    running: { workspaceId: "ws-a", orderStatus: "checking" },
    orphan: { workspaceId: "ws-a", orderStatus: null },
    published: { workspaceId: "ws-a", orderStatus: "published" },
    held: { workspaceId: "ws-a", orderStatus: "held" },
    refunded: { workspaceId: "ws-a", orderStatus: "refunded" },
    stopped: { workspaceId: "ws-a", orderStatus: "stopped" }
  };
  const deps = (over = {}) => ({
    session: async () => member,
    memberRole: async (workspaceId, wallet) => (workspaceId === "ws-a" && wallet === member ? "member" : null),
    campaignScope: async (id) => scopes[id] ?? null,
    studio: () => true,
    ...over
  });
  const request = new Request("https://flusso.example/api/campaigns/x");
  const access = (id, mode, over) => statusOf(requireCampaignAccess(request, id, mode, deps(over)));

  assert.equal(await access("missing", "read"), 404);
  assert.equal(await access("studio", "read"), 200);
  assert.equal(await access("studio", "change"), 200);
  assert.equal(await access("studio", "read", { studio: () => false }), 404, "studio campaigns vanish with the studio");
  assert.equal(await access("studio", "read", { session: async () => null }), 401, "studio campaigns need a signed-in wallet");
  assert.equal(await access("studio", "change", { session: async () => null }), 401);
  const stranger = { session: async () => "0x00000000000000000000000000000000000000b2" };
  assert.equal(await access("studio", "read", stranger), 404, "another wallet's studio campaign does not exist for you");
  assert.equal(await access("studio", "change", stranger), 404);
  assert.equal(await access("studio", "read", { session: async () => member.toUpperCase().replace("0X", "0x") }), 200, "wallet case does not matter");
  assert.equal(await access("ownerless", "read"), 404, "studio campaigns saved before owners are hidden from everyone");
  assert.equal(await access("published", "read", { session: async () => null }), 401);
  assert.equal(await access("published", "read", { session: async () => "0x00000000000000000000000000000000000000b2" }), 403);
  assert.equal(await access("running", "read"), 409, "posts open once the loop has finished");
  assert.equal(await access("orphan", "read"), 409, "a workspace campaign without an order never opens");
  for (const id of ["published", "held", "refunded", "stopped"]) assert.equal(await access(id, "read"), 200, id);
  assert.equal(await access("published", "change"), 409, "only the verification loop changes a paid campaign");
  assert.equal(await access("published", "read", { studio: () => false }), 200, "paid campaigns do not depend on the studio");
});

test("campaign scope comes from the saved campaign and its order, and the studio history lists only studio campaigns", async () => {
  const { campaignScope } = await import("../lib/campaign-access.ts");
  const { saveCampaign, listCampaigns } = await import("../lib/campaign-store.ts");
  const users = await import("../lib/accounts/users.ts");
  const publishers = await import("../lib/publishers/store.ts");
  const { createQuote } = await import("../lib/payments/orders.ts");
  const owner = "0x" + randomBytes(20).toString("hex");
  const { workspaceId } = await users.ensureUser(owner);
  const publisher = await publishers.createPublisher(workspaceId, { kind: "brand", name: "Allbirds" });
  const { orderId } = await createQuote({
    workspaceId,
    publisherId: publisher.id,
    subject: "Allbirds",
    brief: { website: "https://www.allbirds.com", goal: "Grow newsletter signups ahead of a launch", platforms: ["X"] },
    submittedBy: owner,
    baseUrl: "https://flusso.example"
  });
  const studioId = randomUUID();
  const otherId = randomUUID();
  const mine = "0x" + randomBytes(20).toString("hex");
  const theirs = "0x" + randomBytes(20).toString("hex");
  await saveCampaign(pack, orderId, workspaceId);
  await saveCampaign(pack, studioId, null, mine.toUpperCase().replace("0X", "0x"));
  await saveCampaign(pack, otherId, null, theirs);
  await saveCampaign(pack, studioId, null, theirs);

  assert.deepEqual(await campaignScope(orderId), { workspaceId, orderStatus: "quoted", ownerWallet: null });
  assert.deepEqual(await campaignScope(studioId), { workspaceId: null, orderStatus: null, ownerWallet: mine }, "stored lower-case; a re-save keeps the first owner");
  assert.equal(await campaignScope(randomUUID()), null);
  const listed = (await listCampaigns(mine)).map((campaign) => campaign.id);
  assert.deepEqual(listed, [studioId], "a wallet's history holds only its own studio campaigns");
  assert.equal(listed.includes(orderId), false, "paid campaigns never appear in the studio history");
});

test("performance context for a brand stays inside its workspace", async () => {
  const { savePerformanceRecord, getPerformanceContextForBrand } = await import("../lib/performance-store.ts");
  const { saveCampaign } = await import("../lib/campaign-store.ts");
  const brand = "Perfscope " + randomBytes(4).toString("hex");
  const scoped = { ...pack, brief: { ...pack.brief, brand } };
  const [a, b, studio] = [randomUUID(), randomUUID(), randomUUID()];
  await saveCampaign(scoped, a, "ws-perf-a");
  await saveCampaign(scoped, b, "ws-perf-b");
  await saveCampaign(scoped, studio, null);
  const asset = scoped.assets[0];
  const input = { assetId: asset.id, impressions: 100, views: 0, engagements: 10, clicks: 1, conversions: 0, watchTimeSeconds: 0, notes: "" };
  await savePerformanceRecord(a, asset, input);
  await savePerformanceRecord(b, asset, input);
  await savePerformanceRecord(b, scoped.assets[1], { ...input, assetId: scoped.assets[1].id, impressions: 200 });
  await savePerformanceRecord(studio, asset, input);

  const inA = await getPerformanceContextForBrand(brand, scoped.brief.goal, "ws-perf-a");
  const inB = await getPerformanceContextForBrand(brand, scoped.brief.goal, "ws-perf-b");
  const inStudio = await getPerformanceContextForBrand(brand, scoped.brief.goal, null);
  assert.equal(inA.recordCount, 1);
  assert.equal(inB.recordCount, 2);
  assert.equal(inStudio.recordCount, 1, "the studio sees only studio campaigns");
});

test("spend quotas cap each wallet and everyone together, per UTC day", async () => {
  const { takeQuota } = await import("../lib/quota.ts");
  const limits = { perActor: 2, total: 3 };
  const today = new Date("2026-11-28T10:00:00Z");
  await takeQuota("test-feature", "w1", limits, today);
  await takeQuota("test-feature", "w1", limits, today);
  const refused = await statusOf(takeQuota("test-feature", "w1", limits, today));
  assert.equal(refused, 429, "a wallet over its own limit");
  await takeQuota("test-feature", "w2", limits, today);
  assert.equal(await statusOf(takeQuota("test-feature", "w3", limits, today)), 429, "everyone together over the daily total");
  assert.equal(await statusOf(takeQuota("test-feature", "w3", limits, new Date("2026-11-29T00:00:01Z"))), 200, "a new UTC day starts afresh");
  assert.equal(await statusOf(takeQuota("other-feature", "w1", limits, today)), 200, "each feature counts on its own");
});
