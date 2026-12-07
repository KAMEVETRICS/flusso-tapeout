// The worker's real dependencies: Postgres, the models, Zetaris, X Layer and DeWEB. Everything here is
// wiring; the decisions live in processOrder, the loop, the actions and the stores it calls.
import process from "node:process";
import type { Address, Hex } from "viem";
import { scopeKey } from "../accounts/scope";
import { providerGenerator } from "../agent/generator";
import { runEvidenceAgent } from "../agent/run-agent";
import { silentTracer } from "../agent/trace";
import { brandDomain } from "../brand-model";
import { getCampaign, updateCampaignPack } from "../campaign-store";
import { generateCampaign } from "../campaign/generate-campaign";
import { renderCampaignVisuals } from "../visual-rendering";
import { SITE_KEEPER_ABI } from "../chain/abis";
import { campaignIdToBytes16 } from "../chain/ids";
import { createKeeperClient } from "../chain/keeper-client";
import { ensureSiteOpen, onboardPublisher } from "../chain/onboard";
import { publishIndex, publishReceipt } from "../chain/publish-receipt";
import { chainConfig, operatorFromEnv } from "../chain/runtime";
import { xLayerPublicClient } from "../chain/xlayer";
import { RuleLimitsSchema, type RuleLimits } from "../circuit/rule";
import { getDatabase } from "../db";
import { createLoopActions } from "../loop/actions";
import { archiveUrl } from "../loop/archive";
import { runCorrectnessChecks } from "../loop/correctness";
import { assertKeeperIsFlussos, runVerificationLoop } from "../loop/run-loop";
import { secondModelProvider } from "../model-provider";
import { transferFacilitator } from "../payments/facilitator";
import { confirmSettlement, usdtAuthorizationOutcome, type OrderRecord } from "../payments/orders";
import { refundOrder } from "../payments/refund";
import type { PaymentPayload, PaymentRequirements } from "../payments/x402";
import { createContentGenerationProvider } from "../provider";
import { getPublisher, publisherStore, type PublisherRecord } from "../publishers/store";
import { buildReceiptModel } from "../receipt/model";
import { renderIndexHtml, renderReceiptHtml } from "../receipt/render";
import { scrapeSourceDocument } from "../source-ingestion";
import { gatherClaimEvidence } from "../web-verification";
import { loadChecks, receiptPublishedAt, recordCheck } from "./checks-store";
import { describeError, type ProcessDeps } from "./process-order";
import { confirmEach } from "./settle-batch";
import { dbOrderStore } from "./queue";

// Receipts are public pages: they name the public RPC, never XLAYER_RPC_URL, which may carry a key.
const PUBLIC_RPC_URL = "https://rpc.xlayer.tech";
const AGENT_ATTEMPTS = 3;

async function requirePublisher(id: string): Promise<PublisherRecord> {
  const publisher = await getPublisher(id);
  if (!publisher) throw new Error(`publisher ${id} no longer exists`);
  return publisher;
}

function generateFresh(order: OrderRecord, { requireAgent, limits }: { requireAgent: boolean; limits: RuleLimits }) {
  return generateCampaign(
    { brief: order.brief, scopeKey: scopeKey(order.workspaceId, brandDomain(order.brief.website)), workspaceId: order.workspaceId, campaignId: order.id, requireAgent, limits },
    { provider: createContentGenerationProvider(), runAgent: runEvidenceAgent, agentAttempts: AGENT_ATTEMPTS }
  );
}

// The block to read the keeper's history from, and the limits of the rule the keeper pins at the first
// check, both stored once, before that check.
async function checksStart(order: OrderRecord, publisher: PublisherRecord): Promise<{ fromBlock: bigint; limits: RuleLimits }> {
  const sql = getDatabase();
  if (order.checksFromBlock === null) {
    const block = await xLayerPublicClient().getBlockNumber();
    await sql`
      UPDATE campaign_orders SET checks_from_block = ${block.toString()}, rule_limits = ${JSON.stringify(publisher.limits)}::jsonb
      WHERE id = ${order.id} AND checks_from_block IS NULL
    `;
  }
  const rows = await sql`SELECT checks_from_block, rule_limits FROM campaign_orders WHERE id = ${order.id}` as Array<{ checks_from_block: string | number; rule_limits: unknown }>;
  const limits = typeof rows[0].rule_limits === "string" ? JSON.parse(rows[0].rule_limits) : rows[0].rule_limits;
  return { fromBlock: BigInt(String(rows[0].checks_from_block)), limits: RuleLimitsSchema.parse(limits ?? publisher.limits) };
}

async function alert(message: string) {
  console.error("[flusso alert] " + message);
  const url = process.env.ALERT_WEBHOOK_URL?.trim();
  if (!url) return;
  try {
    await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Flusso: " + message }), signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    console.error("[flusso alert] the webhook did not answer: " + (error instanceof Error ? error.message : String(error)));
  }
}

export function liveProcessDeps(): ProcessDeps {
  return {
    orders: dbOrderStore,

    async generate(order) {
      const saved = await getCampaign(order.id);
      if (saved) return { pack: saved.pack };
      const { limits } = await requirePublisher(order.publisherId);
      return { pack: (await generateFresh(order, { requireAgent: false, limits })).pack };
    },

    async keeperOf(publisherId) {
      return (await requirePublisher(publisherId)).keeper;
    },

    async onboard(publisherId) {
      const publisher = await requirePublisher(publisherId);
      const { processor, factory } = chainConfig();
      await onboardPublisher(operatorFromEnv(), { processor, factory }, { id: publisher.id, limits: publisher.limits, authority: publisher.authorityWallet }, publisherStore());
    },

    async loop(order, pack) {
      const publisher = await requirePublisher(order.publisherId);
      if (!publisher.keeper) throw new Error(`publisher ${publisher.id} has no keeper yet`);
      const op = operatorFromEnv();
      const { fromBlock, limits } = await checksStart(order, publisher);
      const provider = createContentGenerationProvider();
      const secondModel = providerGenerator(secondModelProvider(), silentTracer);
      return runVerificationLoop(
        {
          campaignId: order.id,
          pack,
          staleDays: publisher.staleDays,
          recordedChecks: await loadChecks(order.id),
          fromBlock,
          // The rules Flusso set for this publisher: its confirmed rule, and a change still being confirmed.
          allowedRules: [publisher.ruleCircuitId, publisher.pendingRule?.circuitId].filter((id): id is bigint => id != null),
          limits
        },
        {
          keeper: createKeeperClient(op, publisher.keeper),
          correctness: (current) => runCorrectnessChecks(current, {
            generate: secondModel,
            judge: (judged, claims, documents) => provider.judgeEvidence(judged, claims, documents),
            archive: (url) => archiveUrl(url)
          }),
          actions: createLoopActions({
            provider,
            refetch: (source) => scrapeSourceDocument({ id: source.id, title: source.title, url: source.url ?? "", sourceType: source.sourceType, authority: source.authority }, new Date().toISOString()),
            findEvidence: gatherClaimEvidence,
            regenerate: async () => (await generateFresh(order, { requireAgent: true, limits })).pack,
            limits,
            staleDays: publisher.staleDays,
            now: () => new Date()
          }),
          recordCheck: (record) => recordCheck(order.id, record),
          savePack: async (current) => { await updateCampaignPack(order.id, current); },
          now: () => new Date()
        }
      );
    },

    async renderImages(order, pack) {
      const rendered = await renderCampaignVisuals(order.id, pack);
      await updateCampaignPack(order.id, rendered.pack);
    },

    async publish(order, outcome) {
      const publisher = await requirePublisher(order.publisherId);
      const keeper = publisher.keeper as Address;
      const op = operatorFromEnv();
      // Nothing is written to a keeper the publisher has taken back or given to another operator.
      await assertKeeperIsFlussos(createKeeperClient(op, keeper), order.id, null);
      const { processor, processorNumber } = chainConfig();
      const site = await ensureSiteOpen(op, { processor, processorNumber }, publisher.id, publisherStore());
      const [, , pinnedRule] = await op.read<readonly [number, number, bigint, Hex]>({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "campaign", args: [campaignIdToBytes16(order.id)] });
      const { fromBlock, limits } = await checksStart(order, publisher);
      const receiptPublisher = { name: publisher.name, website: publisher.website, xHandle: publisher.xHandle, kind: publisher.kind, wallet: publisher.authorityWallet };
      const model = buildReceiptModel({
        campaignId: order.id,
        pack: outcome.pack,
        publisher: receiptPublisher,
        subject: order.subject,
        checks: outcome.checks,
        limits,
        chain: { processor, keeper, ruleCircuitId: pinnedRule.toString(), checkInputVersion: 1, rpcUrl: PUBLIC_RPC_URL },
        createdAt: order.createdAt.toISOString(),
        publishedAt: (await receiptPublishedAt(order.id)).toISOString()
      });
      const { paths, sealTx } = await publishReceipt(
        op,
        keeper,
        order.id,
        [{ name: "index.html", contentType: "text/html; charset=utf-8", bytes: new TextEncoder().encode(renderReceiptHtml(model)) }],
        { sealSearchFrom: fromBlock }
      );
      // The verifier finds the seal by this transaction (the public RPC reads logs 100 blocks at a time).
      await getDatabase()`UPDATE campaign_orders SET receipt_seal_tx = ${sealTx} WHERE id = ${order.id}`;

      const published = await getDatabase()`
        SELECT id, subject, brief->>'goal' AS goal, updated_at FROM campaign_orders
        WHERE publisher_id = ${publisher.id} AND (status = 'published' OR id = ${order.id}) ORDER BY updated_at DESC
      ` as Array<{ id: string; subject: string; goal: string | null; updated_at: string | Date }>;
      const entries = published.map((row) => ({
        campaignId: campaignIdToBytes16(row.id).slice(2),
        title: row.subject + (row.goal ? ": " + row.goal.slice(0, 80) : ""),
        publishedAt: new Date(row.updated_at).toISOString()
      }));
      // The receipt is sealed: the index is a convenience (the keeper's Receipt events are the full
      // list), and the publisher may rewrite it, so a failure here is reported, not held against the order.
      try {
        await publishIndex(op, keeper, renderIndexHtml(receiptPublisher, entries));
      } catch (error) {
        await alert(`The receipt of order ${order.id} is published, but the site index was not updated: ${describeError(error)}`);
      }
      return site.baseUrl + "/" + paths[0];
    },

    refund: (orderId) => refundOrder(operatorFromEnv(), orderId),
    alert,
    now: () => new Date()
  };
}

// Orders whose payment settled without an answer: settle them from the chain's record.
export async function confirmSettlingOrders(): Promise<void> {
  const rows = await getDatabase()`
    SELECT id FROM campaign_orders WHERE status = 'settling' AND updated_at < now() - interval '1 minute' ORDER BY updated_at LIMIT 20
  ` as Array<{ id: string }>;
  const authorizationOutcome = usdtAuthorizationOutcome(xLayerPublicClient());
  const verifyTransfer = (payment: PaymentPayload, requirements: PaymentRequirements) => transferFacilitator().verify(payment, requirements);
  await confirmEach(
    rows.map((row) => row.id),
    (id) => confirmSettlement(id, { authorizationOutcome, verifyTransfer, now: () => new Date() }),
    async (id) => { await getDatabase()`UPDATE campaign_orders SET updated_at = now() WHERE id = ${id} AND status = 'settling'`; },
    (message) => console.error("Flusso worker: " + describeError(new Error(message)))
  );
}
