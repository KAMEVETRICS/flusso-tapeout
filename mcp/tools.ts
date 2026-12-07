// Flusso for agents (spec §6.11): six MCP tools behind an API key. An agent quotes a campaign for one of
// its key's publishers, pays it with x402 (the payment rides in the tool call's _meta["x402/payment"],
// docs/integration-notes.md §4), follows its checks, and collects the receipt and deliverables.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { CheckRecord } from "../lib/loop/run-loop";
import { customerError } from "../lib/payments/customer-error";
import { DELIVERABLE_STATUSES } from "../lib/payments/deliverables";
import type { OrderRecord } from "../lib/payments/orders";
import { isTransferPayment, PaymentPayloadSchema, paymentRequired, X402_NETWORK, type PaymentPayload, type PaymentRequirements } from "../lib/payments/x402";
import type { PublisherRecord } from "../lib/publishers/store";
import { measurementWords } from "../lib/receipt/words";
import type { VerifyReport } from "../lib/verify/verify-receipt";

export type McpContext = { workspaceId: string; publisherIds: string[]; keyId: string };
type OrderView = Pick<OrderRecord, "id" | "workspaceId" | "publisherId" | "subject" | "status" | "requirements" | "receiptUrl" | "refundTx" | "error">;
type PublisherView = Pick<PublisherRecord, "id" | "name" | "kind" | "website" | "xHandle" | "limits" | "keeper" | "withdrawnAt">;
export type McpDeps = {
  baseUrl: string;
  listPublishers(workspaceId: string): Promise<PublisherView[]>;
  createQuote(p: { workspaceId: string; publisherId: string; subject: string; brief: unknown; submittedBy: string; baseUrl: string }): Promise<{ orderId: string; usdt: string; campaignUsdt: string; setupUsdt: string; requirements: PaymentRequirements }>;
  submitPayment(orderId: string, payment: PaymentPayload): Promise<{ status: string; txHash: string | null; duplicate: boolean }>;
  getOrder(id: string): Promise<OrderView | null>;
  loadChecks(id: string): Promise<CheckRecord[]>;
  deliverables(id: string): Promise<Array<{ id: string; platform: string; text: string; images: Array<{ id: string; altText: string }> }>>;
  image(campaignId: string, imageId: string): Promise<{ mimeType: string; base64: string } | null>;
  verifyReceipt(url: string): Promise<VerifyReport>;
};

const json = (value: unknown) => JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? item.toString() : item));
const ok = (value: Record<string, unknown>, meta?: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text: json(value) }],
  structuredContent: JSON.parse(json(value)),
  ...(meta ? { _meta: meta } : {})
});
const refuse = (message: string, structured?: Record<string, unknown>): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: structured ? json(structured) : message }],
  ...(structured ? { structuredContent: JSON.parse(json(structured)) } : {})
});

const BriefSchema = z.object({
  website: z.string().url(),
  goal: z.string().min(5).max(500),
  audience: z.string().max(300).optional(),
  platforms: z.array(z.string()).min(1).max(8).optional(),
  // How the work should be delivered, e.g. "10 articles for X"; steers the agent and writer.
  deliveryNotes: z.string().max(1000).optional()
});

export function createFlussoMcpServer(ctx: McpContext, deps: McpDeps): McpServer {
  const server = new McpServer({ name: "flusso", version: "1.0.0" });
  const allowed = new Set(ctx.publisherIds);
  // A key sees only its workspace's campaigns for its own publishers.
  const ownOrder = async (id: string) => {
    const order = await deps.getOrder(id);
    return order && order.workspaceId === ctx.workspaceId && allowed.has(order.publisherId) ? order : null;
  };
  const missing = refuse("No campaign with that ID for this API key.");

  server.registerTool("list_publishers", {
    description: "The publishers this API key may run campaigns for, with their rule limits. Names, websites and X handles are self-declared and not verified."
  }, async () => {
    const publishers = (await deps.listPublishers(ctx.workspaceId)).filter((p) => allowed.has(p.id) && !p.withdrawnAt);
    return ok({ publishers: publishers.map((p) => ({ id: p.id, name: p.name, kind: p.kind, website: p.website, xHandle: p.xHandle, selfDeclared: true, limits: p.limits, onXLayer: Boolean(p.keeper) })) });
  });

  server.registerTool("quote_campaign", {
    description: "Price one campaign for a publisher. Returns the order ID, the total in USD₮0 (campaignUsdt plus setupUsdt, a one-time fee charged until the publisher's receipt site is open) and the x402 payment requirement (USD₮0 on X Layer); the quote holds for 15 minutes.",
    inputSchema: { publisherId: z.string(), subject: z.string().max(120).optional(), brief: BriefSchema }
  }, async ({ publisherId, subject, brief }) => {
    if (!allowed.has(publisherId)) return refuse("This API key may not run campaigns for that publisher.");
    const quote = await deps.createQuote({ workspaceId: ctx.workspaceId, publisherId, subject: subject ?? "", brief, submittedBy: "key:" + ctx.keyId, baseUrl: deps.baseUrl });
    const required = paymentRequired({ requirements: quote.requirements, orderId: quote.orderId, baseUrl: deps.baseUrl, description: "Flusso campaign" });
    return ok({ orderId: quote.orderId, usdt: quote.usdt, campaignUsdt: quote.campaignUsdt, setupUsdt: quote.setupUsdt, requirements: quote.requirements, paymentRequired: required });
  });

  server.registerTool("create_campaign", {
    description: "Start a quoted campaign. Attach the x402 payment in _meta[\"x402/payment\"]; without it, the result is the payment requirement. Work starts once the payment settles.",
    inputSchema: { orderId: z.string() }
  }, async ({ orderId }, extra) => {
    const order = await ownOrder(orderId);
    if (!order) return missing;
    const required = paymentRequired({ requirements: order.requirements, orderId, baseUrl: deps.baseUrl, description: "Flusso campaign for " + order.subject });
    const raw = (extra._meta as Record<string, unknown> | undefined)?.["x402/payment"];
    if (!raw) return refuse("Payment required", { ...required, error: "Payment required" });
    const parsed = PaymentPayloadSchema.safeParse(raw);
    if (!parsed.success) return refuse("Invalid payment", { ...required, error: "The payment is not an x402 version 2 payment." });
    const payment = parsed.data as PaymentPayload;
    try {
      const result = await deps.submitPayment(orderId, payment);
      const payer = isTransferPayment(payment) ? null : payment.payload.authorization.from;
      return ok({ campaignId: orderId, status: result.status }, { "x402/payment-response": { success: result.status === "paid", transaction: result.txHash, network: X402_NETWORK, payer } });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return refuse(message, { ...required, error: message });
    }
  });

  server.registerTool("get_campaign", {
    description: "A campaign's status and its checks on X Layer; once published, the receipt URL; if held, the reasons and the refund transaction.",
    inputSchema: { campaignId: z.string() }
  }, async ({ campaignId }) => {
    const order = await ownOrder(campaignId);
    if (!order) return missing;
    const checks = await deps.loadChecks(campaignId);
    const last = checks.at(-1);
    const held = order.status === "held" || order.status === "refunded" || order.status === "failed";
    return ok({
      campaignId,
      status: order.status,
      checks: checks.map((check) => ({ attempt: check.attempt, decision: check.output.decision, inputs: measurementWords(check.measurements), inputBits: check.inputBits.join(""), action: check.action, txHash: check.txHash })),
      receiptUrl: order.receiptUrl,
      ...(held ? {
        hold: {
          reasons: last ? [last.output.failClaims && "claims over the publisher's limits", last.output.failSources && "sources the rule does not accept", last.output.failAgent && "the evidence agent's plan is missing"].filter(Boolean) : [],
          refundTx: order.refundTx?.startsWith("0x") ? order.refundTx : null,
          error: customerError(order)
        }
      } : {})
    });
  });

  server.registerTool("get_deliverables", {
    description: "The campaign's posts, as text, once it is published or held, with the IDs of each post's images (fetch them with get_image).",
    inputSchema: { campaignId: z.string() }
  }, async ({ campaignId }) => {
    const order = await ownOrder(campaignId);
    if (!order) return missing;
    if (!DELIVERABLE_STATUSES.has(order.status)) return refuse(`The deliverables are ready once the campaign is published, held or stopped; it is ${order.status}.`);
    return ok({ campaignId, deliverables: await deps.deliverables(campaignId) });
  });

  server.registerTool("get_image", {
    description: "One of a published campaign's images, by the ID get_deliverables lists. Images are not covered by the receipt.",
    inputSchema: { campaignId: z.string(), imageId: z.string() }
  }, async ({ campaignId, imageId }) => {
    const order = await ownOrder(campaignId);
    if (!order) return missing;
    if (!DELIVERABLE_STATUSES.has(order.status)) return refuse(`The images are ready once the campaign is published; it is ${order.status}.`);
    const image = await deps.image(campaignId, imageId);
    if (!image) return refuse("This campaign has no image with that ID.");
    return { content: [{ type: "image", data: image.base64, mimeType: image.mimeType }] };
  });

  server.registerTool("verify_receipt", {
    description: "Check any Flusso receipt against X Layer: the file is unchanged, every check replays to its decision, and the rule matches its stated limits. Free.",
    inputSchema: { url: z.string() }
  }, async ({ url }) => {
    try {
      return ok({ ...(await deps.verifyReceipt(url)) });
    } catch (error) {
      return refuse(error instanceof Error ? error.message : String(error));
    }
  });

  return server;
}
