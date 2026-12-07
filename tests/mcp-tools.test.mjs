/* global fetch */
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpHttpHandler } from "../mcp/http.ts";
import { createFlussoMcpServer } from "../mcp/tools.ts";

const CTX = { workspaceId: "ws-1", publisherIds: ["pub-1"], keyId: "key-1" };
const GOOD_KEY = "flk_" + "a".repeat(43);
const PAYER = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const REQUIREMENTS = { scheme: "exact", network: "eip155:196", asset: "0x779ded0c9e1022225f8e0630b35a9b54be713736", amount: "30000000", payTo: "0x90F79bf6EB2c4f870365E785982E1f101E93b906", maxTimeoutSeconds: 300, extra: { name: "USD₮0", version: "1" } };
const PAYMENT = {
  x402Version: 2,
  accepted: REQUIREMENTS,
  payload: { signature: "0x" + "22".repeat(65), authorization: { from: PAYER, to: REQUIREMENTS.payTo, value: "30000000", validAfter: "1", validBefore: "9999999999", nonce: "0x" + "33".repeat(32) } }
};

function fakeDeps() {
  const calls = [];
  const order = (id, overrides = {}) => ({ id, workspaceId: "ws-1", publisherId: "pub-1", subject: "Allbirds", status: "quoted", requirements: REQUIREMENTS, receiptUrl: null, refundTx: null, payer: null, paymentTx: null, error: null, feeAtomic: 30_000_000n, ...overrides });
  const orders = { "order-1": order("order-1"), "order-done": order("order-done", { status: "published", receiptUrl: "https://pub-2-1.tapekit.org/c/" + "ab".repeat(16) + "/index.html" }), "order-failed": order("order-failed", { status: "refunded", refundTx: "0x" + "99".repeat(32), error: "HTTP request failed. URL: https://rpc.example/v2/SECRET" }), "order-other": order("order-other", { workspaceId: "ws-2" }), "order-pub2": order("order-pub2", { publisherId: "pub-2" }) };
  return {
    calls,
    baseUrl: "https://flusso.example",
    async listPublishers() { return [{ id: "pub-1", name: "Allbirds", kind: "brand", website: null, xHandle: null, limits: {}, keeper: null, withdrawnAt: null }, { id: "pub-2", name: "Other", kind: "brand", website: null, xHandle: null, limits: {}, keeper: null, withdrawnAt: null }]; },
    async createQuote(p) { calls.push(["createQuote", p]); return { orderId: "order-1", usdt: "30", campaignUsdt: "20", setupUsdt: "10", requirements: REQUIREMENTS }; },
    async submitPayment(orderId, payment) { calls.push(["submitPayment", orderId, payment.payload.authorization.nonce]); return { status: "paid", txHash: "0x" + "ab".repeat(32), duplicate: false }; },
    async getOrder(id) { return orders[id] ?? null; },
    async loadChecks() { return [{ attempt: 1, measurements: { unsupported: 0, conflicts: 0, timeSensitive: 0, missingPrimary: false, stale: false, agentMissing: false }, inputBits: [0, 0, 0, 0, 0, 0, 0, 0, 0], output: { decision: "PUBLISH", failClaims: false, failSources: false, failAgent: false }, txHash: "0x" + "cd".repeat(32), action: null }]; },
    async deliverables(id) { calls.push(["deliverables", id]); return [{ id: "asset-1", platform: "X", text: "Hello", images: [{ id: "visual-1", altText: "A chart" }] }]; },
    async image(id, imageId) { calls.push(["image", id, imageId]); return imageId === "visual-1" ? { mimeType: "image/webp", base64: "UklGRg==" } : null; },
    async verifyReceipt(url) { calls.push(["verifyReceipt", url]); return { url, campaignId: null, issuedByFlusso: true, fileIntact: true, checksReplayed: true, ruleMatchesLimits: true, finalInputsMatchClaims: true, sources: [], problems: [] }; }
  };
}

async function connect(deps = fakeDeps(), ctx = CTX) {
  const server = createFlussoMcpServer(ctx, deps);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client, deps };
}

test("the seven tools are listed", async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["create_campaign", "get_campaign", "get_deliverables", "get_image", "list_publishers", "quote_campaign", "verify_receipt"]);
});

test("an unauthenticated request is rejected", async () => {
  const handler = createMcpHttpHandler({ resolveApiKey: async (key) => (key === GOOD_KEY ? CTX : null), deps: fakeDeps() });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/mcp`;
  const initialize = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  try {
    assert.equal((await fetch(base, { method: "POST", headers, body: initialize })).status, 401);
    assert.equal((await fetch(base, { method: "POST", headers: { ...headers, authorization: "Bearer flk_" + "b".repeat(43) }, body: initialize })).status, 401);
    const ok = await fetch(base, { method: "POST", headers: { ...headers, authorization: "Bearer " + GOOD_KEY }, body: initialize });
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /"name":"flusso"/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("create_campaign without payment returns the payment requirement", async () => {
  const { client, deps } = await connect();
  const result = await client.callTool({ name: "create_campaign", arguments: { orderId: "order-1" } });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.x402Version, 2);
  assert.equal(result.structuredContent.error, "Payment required");
  assert.deepEqual(result.structuredContent.accepts, [REQUIREMENTS]);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.equal(deps.calls.some((call) => call[0] === "submitPayment"), false);
});

test("create_campaign with a valid payment starts the campaign", async () => {
  const { client, deps } = await connect();
  const result = await client.callTool({ name: "create_campaign", arguments: { orderId: "order-1" }, _meta: { "x402/payment": PAYMENT } });
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, { campaignId: "order-1", status: "paid" });
  assert.deepEqual(deps.calls.find((call) => call[0] === "submitPayment"), ["submitPayment", "order-1", PAYMENT.payload.authorization.nonce]);
  assert.deepEqual(result._meta["x402/payment-response"], { success: true, transaction: "0x" + "ab".repeat(32), network: "eip155:196", payer: PAYER });
});

test("a key cannot use a publisher outside its list", async () => {
  const { client, deps } = await connect();
  const quote = await client.callTool({ name: "quote_campaign", arguments: { publisherId: "pub-2", brief: { website: "https://other.example", goal: "Grow newsletter signups" } } });
  assert.equal(quote.isError, true);
  assert.equal(deps.calls.some((call) => call[0] === "createQuote"), false);
  for (const campaignId of ["order-pub2", "order-other"]) {
    const read = await client.callTool({ name: "get_campaign", arguments: { campaignId } });
    assert.equal(read.isError, true, campaignId);
  }
  const listed = await client.callTool({ name: "list_publishers", arguments: {} });
  assert.deepEqual(listed.structuredContent.publishers.map((p) => p.id), ["pub-1"]);
});

test("a key quotes for its own publisher, as the key", async () => {
  const { client, deps } = await connect();
  const quote = await client.callTool({ name: "quote_campaign", arguments: { publisherId: "pub-1", subject: "Allbirds", brief: { website: "https://www.allbirds.com", goal: "Grow newsletter signups", platforms: ["X"] } } });
  assert.equal(quote.structuredContent.orderId, "order-1");
  assert.deepEqual([quote.structuredContent.usdt, quote.structuredContent.campaignUsdt, quote.structuredContent.setupUsdt], ["30", "20", "10"], "the one-time setup fee is shown apart");
  assert.equal(deps.calls[0][1].submittedBy, "key:key-1");
  assert.equal(deps.calls[0][1].workspaceId, "ws-1");
});

test("an agent can say how it wants the campaign delivered", async () => {
  const { client, deps } = await connect();
  const notes = "10 image slides across 5 TikTok carousels";
  await client.callTool({ name: "quote_campaign", arguments: { publisherId: "pub-1", brief: { website: "https://www.allbirds.com", goal: "Grow newsletter signups", platforms: ["TikTok"], deliveryNotes: notes } } });
  assert.equal(deps.calls[0][1].brief.deliveryNotes, notes);
});

test("deliverables wait until the campaign is published or held", async () => {
  const { client } = await connect();
  assert.equal((await client.callTool({ name: "get_deliverables", arguments: { campaignId: "order-1" } })).isError, true);
  const done = await client.callTool({ name: "get_deliverables", arguments: { campaignId: "order-done" } });
  assert.deepEqual(done.structuredContent.deliverables, [{ id: "asset-1", platform: "X", text: "Hello", images: [{ id: "visual-1", altText: "A chart" }] }]);
  const image = await client.callTool({ name: "get_image", arguments: { campaignId: "order-done", imageId: "visual-1" } });
  assert.deepEqual(image.content.find((part) => part.type === "image"), { type: "image", data: "UklGRg==", mimeType: "image/webp" });
  assert.equal((await client.callTool({ name: "get_image", arguments: { campaignId: "order-done", imageId: "visual-9" } })).isError, true);
  assert.equal((await client.callTool({ name: "get_image", arguments: { campaignId: "order-1", imageId: "visual-1" } })).isError, true, "not before it is published");
  const status = await client.callTool({ name: "get_campaign", arguments: { campaignId: "order-done" } });
  assert.equal(status.structuredContent.receiptUrl.startsWith("https://pub-2-1.tapekit.org/"), true);
  assert.equal(status.structuredContent.checks[0].decision, "PUBLISH");
});

test("an agent never sees Flusso's internal error text", async () => {
  const { client } = await connect();
  const result = await client.callTool({ name: "get_campaign", arguments: { campaignId: "order-failed" } });
  assert.equal(result.structuredContent.hold.error, "something went wrong on Flusso's side, and it could not finish the campaign within 24 hours.");
  assert.doesNotMatch(JSON.stringify(result), /SECRET|rpc\.example/);
});

test("verify_receipt needs no payment", async () => {
  const { client, deps } = await connect();
  const url = "https://pub-2-1.tapekit.org/c/" + "ab".repeat(16) + "/index.html";
  const result = await client.callTool({ name: "verify_receipt", arguments: { url } });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.fileIntact, true);
  assert.deepEqual(deps.calls, [["verifyReceipt", url]]);
});
