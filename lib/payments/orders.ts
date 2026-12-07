// Paid campaign orders (spec §6.10): a quote for one campaign, then one payment for exactly that fee,
// settled before any work starts. Flusso keeps no balances and never holds a customer's money for
// later: the order either takes the payment or it doesn't.
import { randomUUID } from "node:crypto";
import process from "node:process";
import { decodeEventLog, formatUnits, getAddress, isAddress, isAddressEqual, parseAbi, type Address, type Hash, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { logActivity } from "../accounts/store";
import { LOG_CHUNK_BLOCKS, xLayerPublicClient } from "../chain/xlayer";
import { getDatabase } from "../db";
import { HttpError } from "../http";
import { getPublisher } from "../publishers/store";
import { BriefInputSchema, type BriefInput } from "../schemas";
import type { Facilitator, SettleResult, VerifyResult } from "./facilitator";
import { quoteExpired } from "./open-quote";
import { quoteOrder, setupFeeUsdt, USDT_DECIMALS } from "./pricing";
import { buildRequirements, isTransferPayment, paymentNonce, X402_NETWORK, type ExactPaymentPayload, type PaymentPayload, type PaymentRequirements } from "./x402";

// "stopped": the publisher's own wallet acted on its keeper mid-campaign (lib/loop/run-loop.ts
// KeeperInterferenceError); no automatic refund, and a person decides.
export type OrderStatus = "quoted" | "settling" | "paid" | "generating" | "checking" | "publishing" | "published" | "held" | "failed" | "refunded" | "stopped";
export type OrderRecord = {
  id: string;
  workspaceId: string;
  publisherId: string;
  subject: string;
  brief: BriefInput;
  submittedBy: string;
  feeAtomic: bigint;
  requirements: PaymentRequirements;
  payment: PaymentPayload | null;
  payer: Address | null;
  paymentTx: Hash | null;
  status: OrderStatus;
  attempts: number;
  nextAttemptAt: Date | null;
  firstFailureAt: Date | null;
  error: string | null;
  receiptUrl: string | null;
  refundTx: string | null;
  checksFromBlock: bigint | null;
  createdAt: Date;
};

type OrderRow = Record<string, unknown> & { id: string; created_at: string | Date };
const json = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value);
const date = (value: unknown) => (value == null ? null : new Date(value as string));

function toOrder(row: OrderRow): OrderRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id as string,
    publisherId: row.publisher_id as string,
    subject: row.subject as string,
    brief: BriefInputSchema.parse(json(row.brief)),
    submittedBy: row.submitted_by as string,
    feeAtomic: BigInt(String(row.fee_atomic)),
    requirements: json(row.requirements) as PaymentRequirements,
    payment: row.payment == null ? null : (json(row.payment) as PaymentPayload),
    payer: row.payer ? getAddress(row.payer as string) : null,
    paymentTx: (row.payment_tx as Hash | null) ?? null,
    status: row.status as OrderStatus,
    attempts: Number(row.attempts),
    nextAttemptAt: date(row.next_attempt_at),
    firstFailureAt: date(row.first_failure_at),
    error: (row.error as string | null) ?? null,
    receiptUrl: (row.receipt_url as string | null) ?? null,
    refundTx: (row.refund_tx as string | null) ?? null,
    checksFromBlock: row.checks_from_block == null ? null : BigInt(String(row.checks_from_block)),
    createdAt: new Date(row.created_at)
  };
}

export async function getOrder(id: string): Promise<OrderRecord | null> {
  const rows = await getDatabase()`SELECT * FROM campaign_orders WHERE id = ${id}` as OrderRow[];
  return rows[0] ? toOrder(rows[0]) : null;
}

export async function requireOrder(id: string): Promise<OrderRecord> {
  const order = await getOrder(id);
  if (!order) throw new HttpError(404, "Campaign not found.");
  return order;
}

// Payments go to the operator wallet, which also sends refunds from its float.
export function payToAddress(env = process.env): Address {
  const key = env.OPERATOR_PRIVATE_KEY?.trim();
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("OPERATOR_PRIVATE_KEY is missing: payments are made to the operator wallet.");
  return privateKeyToAccount(key as Hex).address;
}

// submittedBy is a wallet, or "key:<id>" for an agent's API key.
const actorKey = (actor: string) => (isAddress(actor) ? actor.toLowerCase() : actor);

export async function createQuote(p: { workspaceId: string; publisherId: string; subject: string; brief: unknown; submittedBy: string; baseUrl: string }): Promise<{ orderId: string; usdt: string; campaignUsdt: string; setupUsdt: string; requirements: PaymentRequirements }> {
  const brief = BriefInputSchema.parse(p.brief);
  const publisher = await getPublisher(p.publisherId);
  if (!publisher || publisher.workspaceId !== p.workspaceId) throw new HttpError(404, "Publisher not found in this workspace.");
  if (publisher.withdrawnAt) throw new HttpError(409, "This publisher's circuit was withdrawn, so Flusso can no longer publish for it.");
  const subject = (p.subject.trim() || brief.brand || publisher.name).slice(0, 120);
  // The one-time setup fee pays for the receipt site, so it is charged until that site is open.
  const fee = quoteOrder(brief, { setup: !publisher.siteOpen, setupUsdt: setupFeeUsdt(process.env) });
  const requirements = buildRequirements({ atomic: fee.atomic, payTo: payToAddress() });
  const orderId = randomUUID();
  await getDatabase()`
    INSERT INTO campaign_orders (id, workspace_id, publisher_id, subject, brief, submitted_by, fee_atomic, requirements, status)
    VALUES (${orderId}, ${p.workspaceId}, ${p.publisherId}, ${subject}, ${JSON.stringify(brief)}::jsonb, ${actorKey(p.submittedBy)}, ${fee.atomic.toString()}, ${JSON.stringify(requirements)}::jsonb, 'quoted')
  `;
  return { orderId, usdt: fee.usdt, campaignUsdt: fee.campaignUsdt, setupUsdt: fee.setupUsdt, requirements };
}

// The payment must be for exactly this quote: same scheme, network, asset, amount and recipient, inside
// its signed time window.
function checkPaymentMatches(payment: PaymentPayload, required: PaymentRequirements, now: Date) {
  const accepted = payment.accepted;
  if (accepted.scheme !== "exact" || accepted.network !== X402_NETWORK) throw new HttpError(400, "The payment is for another network; pay with USD₮0 on X Layer.");
  if (!isAddressEqual(accepted.asset, required.asset)) throw new HttpError(400, "The payment must be in USD₮0.");
  if (accepted.amount !== required.amount) throw new HttpError(400, "The payment amount does not match the quoted fee.");
  if (!isAddressEqual(accepted.payTo, required.payTo)) throw new HttpError(400, "The payment is to the wrong address.");
  if (isTransferPayment(payment)) return;
  const auth = payment.payload.authorization;
  if (auth.value !== required.amount) throw new HttpError(400, "The signed amount does not match the quoted fee.");
  if (!isAddressEqual(auth.to, required.payTo)) throw new HttpError(400, "The signed payment is to the wrong address.");
  const seconds = now.getTime() / 1000;
  if (Number(auth.validBefore) <= seconds || Number(auth.validAfter) > seconds) throw new HttpError(400, "The payment authorization is not valid now; sign it again.");
}

// How far X Layer's block time may trail the server's clock when a transfer is held to its quote.
const TRANSFER_CLOCK_SKEW_MS = 120_000;

const isUniqueViolation = (error: unknown) => (error as { code?: string } | null)?.code === "23505";

// Marks a settling order paid; false when it was no longer settling (another check recorded it first,
// or it was freed), and then nothing is logged.
async function recordPaid(order: OrderRecord, payer: Address, txHash: Hash | null): Promise<boolean> {
  const changed = await getDatabase()`
    UPDATE campaign_orders SET status = 'paid', payer = ${payer.toLowerCase()}, payment_tx = COALESCE(${txHash}, payment_tx), error = NULL, updated_at = now()
    WHERE id = ${order.id} AND status = 'settling' RETURNING id
  ` as unknown[];
  if (!changed.length) return false;
  await logActivity(order.workspaceId, payer, "campaign_paid", { orderId: order.id, payer, txHash, usdt: formatUnits(order.feeAtomic, USDT_DECIMALS) });
  return true;
}

async function releaseClaim(orderId: string, reason: string) {
  await getDatabase()`
    UPDATE campaign_orders SET status = 'quoted', payment_nonce = NULL, payment = NULL, payer = NULL, payment_tx = NULL, error = ${reason}, updated_at = now()
    WHERE id = ${orderId} AND status = 'settling'
  `;
}

// Checks the payment against the quote, verifies it, claims its nonce for this order, then settles it.
// The order is paid only once settlement succeeds; the same payment again returns the order as it is.
// For OKX, the chain decides: an authorization whose nonce is already used is refused, and a settlement
// counts only when its transaction moved the fee to Flusso. A used nonce alone proves nothing, because
// the payer can spend it on a transfer to anyone. The fake facilitator (development only) is trusted.
export async function submitPayment(orderId: string, payment: PaymentPayload, facilitator: Facilitator, chain: PaymentChain = liveChain()): Promise<{ status: "paid" | "settling"; txHash: Hash | null; duplicate: boolean }> {
  const sql = getDatabase();
  const order = await requireOrder(orderId);
  const nonce = paymentNonce(payment);

  const claimed = await sql`SELECT id, status, payment_tx FROM campaign_orders WHERE payment_nonce = ${nonce}` as Array<{ id: string; status: OrderStatus; payment_tx: Hash | null }>;
  if (claimed[0]) {
    if (claimed[0].id !== orderId) throw new HttpError(409, "This payment was already used for another campaign.");
    return { status: claimed[0].status === "settling" ? "settling" : "paid", txHash: claimed[0].payment_tx, duplicate: true };
  }
  if (order.status === "settling") throw new HttpError(409, "A payment for this campaign is being confirmed on X Layer. Check its status in a minute.");
  if (order.status !== "quoted") throw new HttpError(409, "This campaign is already paid.");
  if (quoteExpired(order.createdAt)) throw new HttpError(410, "This quote expired after 15 minutes. Request a new quote.");
  checkPaymentMatches(payment, order.requirements, new Date());
  // A plain transfer proves only who sent money, and when, so it pays only for a quote a signed-in
  // wallet asked for: an API key's quote has no wallet to hold the transfer to.
  const transfer = isTransferPayment(payment) || facilitator.kind === "transfer";
  if (transfer && !isAddress(order.submittedBy)) throw new HttpError(400, "Agents pay with x402: a plain transfer cannot be tied to an API key's quote.");

  const checked = facilitator.kind === "okx" && !isTransferPayment(payment) ? payment : null;
  if (checked && (await chain.authorizationOutcome(checked.payload.authorization, order.requirements, null)).state !== "unused") {
    throw new HttpError(409, "This payment authorization was already used. Sign a new payment.");
  }

  const verified = await facilitator.verify(payment, order.requirements);
  if (!verified.isValid) throw new HttpError(402, `The payment was not accepted: ${verified.invalidReason ?? "the facilitator refused it"}.`);
  if (transfer) {
    if (!verified.payer || !isAddressEqual(verified.payer, order.submittedBy as Address)) throw new HttpError(403, "The transfer must come from the wallet that asked for the quote.");
    // An older transfer (an earlier campaign's, or an x402 settlement's) never pays for a new quote.
    if (!verified.paidAt || verified.paidAt.getTime() < order.createdAt.getTime() - TRANSFER_CLOCK_SKEW_MS) {
      throw new HttpError(400, "This transfer was made before the quote. Send the fee for this campaign as a new transfer.");
    }
  }

  const payer = verified.payer ?? (isTransferPayment(payment) ? null : getAddress(payment.payload.authorization.from));
  let taken: unknown[];
  try {
    taken = await sql`
      UPDATE campaign_orders SET payment_nonce = ${nonce}, payment = ${JSON.stringify(payment)}::jsonb, payer = ${payer?.toLowerCase() ?? null}, status = 'settling', updated_at = now()
      WHERE id = ${orderId} AND status = 'quoted' AND payment_nonce IS NULL RETURNING id
    ` as unknown[];
  } catch (error) {
    if (isUniqueViolation(error)) throw new HttpError(409, "This payment was already used for another campaign.");
    throw error;
  }
  if (!taken.length) throw new HttpError(409, "Another payment for this campaign arrived first. Check its status.");

  let settled: SettleResult;
  try {
    settled = await facilitator.settle(payment, order.requirements);
  } catch (error) {
    // No answer: the payment may still land, so the order waits for confirmSettlement to check the chain.
    // The customer sees the stored error, so the raw one only goes to the log.
    console.error(`[flusso] the settlement of order ${orderId} got no answer: ${error instanceof Error ? error.message : String(error)}`);
    await sql`UPDATE campaign_orders SET error = ${"the payment is being checked on X Layer, because its confirmation did not arrive"}, updated_at = now() WHERE id = ${orderId}`;
    throw new HttpError(502, "The payment could not be confirmed yet. Its status updates once X Layer shows it; do not pay again.");
  }
  if (settled.success && settled.txHash && checked) {
    const outcome = await chain.authorizationOutcome(checked.payload.authorization, order.requirements, settled.txHash);
    if (outcome.state === "not-paid") {
      console.error(`[flusso] order ${orderId}: the settlement ${settled.txHash} did not pay the fee (${outcome.reason})`);
      await releaseClaim(orderId, "the payment did not pay the fee to Flusso");
      throw new HttpError(402, "The payment did not pay the fee to Flusso. Sign a new payment.");
    }
    if (outcome.state === "unused") settled = { ...settled, success: false, pending: true };
  }
  if (settled.success && settled.txHash) {
    if (await recordPaid(order, settled.payer ?? (payer as Address), settled.txHash)) return { status: "paid", txHash: settled.txHash, duplicate: false };
    const current = await requireOrder(orderId);
    if (current.status !== "quoted" && current.status !== "settling") return { status: "paid", txHash: current.paymentTx ?? settled.txHash, duplicate: false };
    console.error(`[flusso] payment ${settled.txHash} settled for order ${orderId}, which no longer waits for it (${current.status})`);
    throw new HttpError(409, "This payment settled after the campaign stopped waiting for it. Contact Flusso with its transaction hash; do not pay again.");
  }
  // Anything short of a clear success keeps the order settling: a signed authorization can still land
  // until it expires, so confirmSettlement decides from the chain, and the customer never pays twice.
  const reason = settled.errorReason ?? (settled.pending ? "settlement pending" : "the facilitator gave no transaction");
  await sql`UPDATE campaign_orders SET payment_tx = COALESCE(${settled.txHash ?? null}, payment_tx), error = ${"settlement not confirmed: " + reason}, updated_at = now() WHERE id = ${orderId}`;
  return { status: "settling", txHash: settled.txHash ?? null, duplicate: false };
}

// What the chain shows for an x402 authorization: its nonce unused; used by a transaction that paid
// the fee to Flusso; or used without paying it.
export type AuthorizationOutcome = { state: "unused" } | { state: "paid"; txHash: Hash } | { state: "not-paid"; reason: string };
type Authorization = ExactPaymentPayload["payload"]["authorization"];
export type PaymentChain = {
  // txHash: the transaction the facilitator reported, if any; otherwise the one that used the nonce.
  authorizationOutcome: (authorization: Authorization, requirements: PaymentRequirements, txHash: Hash | null) => Promise<AuthorizationOutcome>;
};

export type SettlementDeps = PaymentChain & {
  // Checks a plain transfer on chain again (the transfer fallback's verify).
  verifyTransfer: (payment: PaymentPayload, requirements: PaymentRequirements) => Promise<VerifyResult>;
  now: () => Date;
};

// For an order left settling: paid once the chain shows its authorization paid the fee to Flusso;
// back to quoted when it was used without paying it, or expired unused (it can then never move money).
export async function confirmSettlement(orderId: string, deps: SettlementDeps): Promise<OrderStatus> {
  const order = await requireOrder(orderId);
  if (order.status !== "settling") return order.status;
  if (!order.payment) {
    await releaseClaim(orderId, "the payment was not kept; pay again");
    return "quoted";
  }
  if (isTransferPayment(order.payment)) {
    // A transfer is already on chain: confirm it there, and free the order only when the chain says
    // it does not pay for this quote. If the chain cannot be read, try again later.
    let verified: VerifyResult;
    try {
      verified = await deps.verifyTransfer(order.payment, order.requirements);
    } catch (error) {
      console.error(`[flusso] could not check transfer ${order.payment.payload.transaction} for order ${orderId}: ${error instanceof Error ? error.message : String(error)}`);
      return "settling";
    }
    if (verified.isValid && verified.payer) {
      await recordPaid(order, verified.payer, order.payment.payload.transaction);
      return "paid";
    }
    await releaseClaim(orderId, "the transfer could not be confirmed on X Layer; submit its hash again");
    return "quoted";
  }
  const authorization = order.payment.payload.authorization;
  const outcome = await deps.authorizationOutcome(authorization, order.requirements, order.paymentTx);
  if (outcome.state === "paid") {
    await recordPaid(order, getAddress(authorization.from), outcome.txHash);
    return "paid";
  }
  if (outcome.state === "not-paid") {
    console.error(`[flusso] order ${orderId}: its payment authorization was used without paying the fee (${outcome.reason})`);
    await releaseClaim(orderId, "the payment authorization was used, but it did not pay the fee to Flusso");
    return "quoted";
  }
  if (deps.now().getTime() / 1000 > Number(authorization.validBefore)) {
    await releaseClaim(orderId, "the payment expired before it settled");
    return "quoted";
  }
  return "settling";
}

const EIP3009_ABI = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)"
]);
// How far back to look for the transaction that used a nonce. An order waits for at most its
// authorization's few minutes; one used before that is never taken as payment.
const AUTHORIZATION_LOOKBACK_BLOCKS = 20_000n;

type ChainReader = Pick<PublicClient, "readContract" | "getBlockNumber" | "getLogs" | "getTransactionReceipt">;

function decoded(log: TransactionReceipt["logs"][number]) {
  try {
    return decodeEventLog({ abi: EIP3009_ABI, data: log.data, topics: log.topics as [Hash, ...Hash[]] });
  } catch {
    return null;
  }
}

// The receipt pays the fee for this authorization: it succeeded, and right after USD₮0's
// AuthorizationUsed log for (payer, nonce) is a USD₮0 Transfer of exactly the fee from the payer to
// payTo. A fee sent elsewhere in the same transaction pays for nothing.
function paysTheFee(receipt: Pick<TransactionReceipt, "status" | "logs">, authorization: Authorization, requirements: PaymentRequirements) {
  if (receipt.status !== "success") return false;
  const logs = receipt.logs.filter((log) => isAddressEqual(log.address, requirements.asset));
  const used = logs.findIndex((log) => {
    const event = decoded(log);
    return event?.eventName === "AuthorizationUsed" && isAddressEqual(event.args.authorizer, authorization.from) && event.args.nonce.toLowerCase() === authorization.nonce.toLowerCase();
  });
  if (used < 0) return false;
  // Only the log right after: USD₮0 logs AuthorizationUsed, then the Transfer. The log before belongs
  // to whatever came earlier in the transaction, such as another authorization paying its own fee.
  const event = logs[used + 1] ? decoded(logs[used + 1]) : null;
  return event?.eventName === "Transfer" && isAddressEqual(event.args.from, authorization.from) && isAddressEqual(event.args.to, requirements.payTo) && event.args.value === BigInt(requirements.amount);
}

// USD₮0 on X Layer, read from the chain.
// The transaction's receipt, or null while it is not mined. Any other failure to read the chain is
// left to the caller to retry.
async function receiptOrNull(client: ChainReader, hash: Hash): Promise<Pick<TransactionReceipt, "status" | "logs"> | null> {
  try {
    return await client.getTransactionReceipt({ hash });
  } catch (error) {
    if (/could not be found|not found/i.test(error instanceof Error ? error.message : String(error))) return null;
    throw error;
  }
}

// txHash is only a hint (the facilitator's transaction, or one stored earlier). Anyone holding the
// signed authorization can submit it, so when that transaction did not pay, the nonce decides: unused
// (it can still pay), or used by a transaction that did or did not pay the fee.
export function usdtAuthorizationOutcome(client: ChainReader): PaymentChain["authorizationOutcome"] {
  return async (authorization, requirements, txHash) => {
    if (txHash) {
      const reported = await receiptOrNull(client, txHash);
      if (reported && paysTheFee(reported, authorization, requirements)) return { state: "paid", txHash };
    }
    const used = await client.readContract({ address: requirements.asset, abi: EIP3009_ABI, functionName: "authorizationState", args: [authorization.from, authorization.nonce] });
    if (!used) return { state: "unused" };
    // The public RPC reads logs 100 blocks at a time; the payment is most likely recent, so newest first.
    let hash: Hash | null = null;
    const latest = await client.getBlockNumber();
    const oldest = latest > AUTHORIZATION_LOOKBACK_BLOCKS ? latest - AUTHORIZATION_LOOKBACK_BLOCKS : 0n;
    for (let to = latest; to >= oldest && !hash; to -= LOG_CHUNK_BLOCKS) {
      const from = to - LOG_CHUNK_BLOCKS + 1n > oldest ? to - LOG_CHUNK_BLOCKS + 1n : oldest;
      const found = await client.getLogs({ address: requirements.asset, event: EIP3009_ABI[1], args: { authorizer: authorization.from, nonce: authorization.nonce }, fromBlock: from, toBlock: to });
      if (found.length) hash = found[0].transactionHash as Hash;
      if (from === 0n) break;
    }
    if (!hash) return { state: "not-paid", reason: "the nonce was used, and no recent transaction using it was found" };
    const receipt = await receiptOrNull(client, hash);
    if (!receipt) return { state: "unused" };
    return paysTheFee(receipt, authorization, requirements) ? { state: "paid", txHash: hash } : { state: "not-paid", reason: "transaction " + hash + " did not pay the fee to Flusso for this authorization" };
  };
}

function liveChain(): PaymentChain {
  return { authorizationOutcome: usdtAuthorizationOutcome(xLayerPublicClient()) };
}

export type OrderSummary = { id: string; subject: string; status: OrderStatus; feeAtomic: bigint; receiptUrl: string | null; createdAt: Date };

// A workspace's campaigns, newest first.
export async function listOrders(workspaceId: string, limit = 50): Promise<OrderSummary[]> {
  const rows = await getDatabase()`
    SELECT id, subject, status, fee_atomic, receipt_url, created_at FROM campaign_orders
    WHERE workspace_id = ${workspaceId} ORDER BY created_at DESC LIMIT ${limit}
  ` as Array<{ id: string; subject: string; status: OrderStatus; fee_atomic: string | number; receipt_url: string | null; created_at: string | Date }>;
  return rows.map((row) => ({ id: row.id, subject: row.subject, status: row.status, feeAtomic: BigInt(String(row.fee_atomic)), receiptUrl: row.receipt_url, createdAt: new Date(row.created_at) }));
}
