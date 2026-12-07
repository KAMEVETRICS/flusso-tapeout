// Flusso's MCP server for agents, on MCP_PORT (default 3108) at /mcp.
//
//   npm run mcp
import http from "node:http";
import process from "node:process";
import { ensureAccountSchema } from "../lib/accounts/schema";
import { resolveApiKey } from "../lib/accounts/store";
import { appUrl } from "../lib/app-url";
import { getCampaign } from "../lib/campaign-store";
import { assetBodyText, postImages } from "../lib/deliverable-text";
import { getCampaignVisual } from "../lib/visual-store";
import { loadChecks } from "../lib/jobs/checks-store";
import { facilitatorFromEnv } from "../lib/payments/facilitator";
import { createQuote, getOrder, payToAddress, submitPayment } from "../lib/payments/orders";
import { listPublishers } from "../lib/publishers/store";
import { chainConfig } from "../lib/chain/runtime";
import { liveVerifyChain } from "../lib/verify/live-chain";
import { verifyReceipt } from "../lib/verify/verify-receipt";
import { createMcpHttpHandler } from "./http";
import type { McpDeps } from "./tools";

const port = Number(process.env.MCP_PORT || 3108);

function flussoIdentity() {
  try {
    return { processor: chainConfig().processor, operator: payToAddress() };
  } catch {
    return null;
  }
}

const deps: McpDeps = {
  baseUrl: appUrl().origin,
  listPublishers,
  createQuote,
  submitPayment: (orderId, payment) => submitPayment(orderId, payment, facilitatorFromEnv()),
  getOrder,
  loadChecks,
  async deliverables(id) {
    const campaign = await getCampaign(id);
    return campaign ? campaign.pack.assets.map((asset) => ({ id: asset.id, platform: asset.platform, text: assetBodyText(asset), images: postImages(campaign.pack, asset.id) })) : [];
  },
  async image(campaignId, imageId) {
    const visual = await getCampaignVisual(campaignId, imageId);
    return visual ? { mimeType: visual.mimeType, base64: visual.imageBase64 } : null;
  },
  verifyReceipt: (url) => verifyReceipt(url, { fetch, chain: liveVerifyChain(), recheckSources: false, flusso: flussoIdentity() })
};

await ensureAccountSchema();
http.createServer(createMcpHttpHandler({ resolveApiKey, deps })).listen(port, () => {
  console.log(`Flusso MCP server on http://localhost:${port}/mcp`);
});
