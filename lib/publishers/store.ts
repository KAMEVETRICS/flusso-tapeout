// Publishers: the brands and creators a workspace publishes for. Each holds its rule limits, its
// SiteKeeper on X Layer once onboarded, and at most one rule change waiting for the authority's
// signature. Names, websites and X handles are self-declared and never verified.
import { randomUUID } from "node:crypto";
import { getAddress, type Address, type Hash, type Hex, type TypedDataDefinition } from "viem";
import { z } from "zod";
import { SITE_KEEPER_ABI } from "../chain/abis";
import { tapeOutRule, type PublisherChainState, type PublisherChainStore } from "../chain/onboard";
import { authorityTypedData, relayAuthorityAction, type AuthorityAction } from "../chain/relay";
import { chainConfig, operatorFromEnv } from "../chain/runtime";
import { canonicalLimits, PRESETS, RuleLimitsSchema, type RuleLimits } from "../circuit/rule";
import { getDatabase } from "../db";
import { HttpError } from "../http";
import { QUOTAS, takeQuota } from "../quota";

// A signed authority action is good for an hour.
const SIGNATURE_SECONDS = 3600;

const blankToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
export const PublisherInputSchema = z.object({
  kind: z.enum(["brand", "creator"]),
  name: z.string().trim().min(1, "must be 1 to 80 characters").max(80, "must be 1 to 80 characters"),
  website: z.preprocess(blankToUndefined, z.string().trim().url("must be a web address").refine((value) => /^https?:\/\//i.test(value), "must be an http(s) address").optional()),
  xHandle: z.preprocess(blankToUndefined, z.string().trim().regex(/^@?[A-Za-z0-9_]{1,15}$/, "must be an X handle: up to 15 letters, digits or underscores").optional())
});
export type PublisherInput = z.input<typeof PublisherInputSchema>;

export type PendingRule = { circuitId: bigint; limits: RuleLimits };
export type PublisherRecord = {
  id: string;
  workspaceId: string;
  kind: "brand" | "creator";
  name: string;
  website: string | null;
  xHandle: string | null;
  authorityWallet: Address;
  limits: RuleLimits;
  staleDays: number;
  pendingRule: PendingRule | null;
  withdrawnAt: string | null;
} & PublisherChainState;

// What changing a rule on X Layer needs; tests supply their own.
export type RuleChain = {
  // The processor rule circuits are taped out on: a circuit is reused only on the same one.
  processor: Address;
  tapeOutRule(limits: RuleLimits): Promise<bigint>;
  typedData(keeper: Address, action: AuthorityAction, deadline: bigint): Promise<TypedDataDefinition>;
  relay(keeper: Address, action: AuthorityAction, deadline: bigint, signature: Hex): Promise<Hash>;
  readRule(keeper: Address): Promise<bigint>;
  readWithdrawn(keeper: Address): Promise<boolean>;
  now(): Date;
};

export function liveRuleChain(): RuleChain {
  const op = operatorFromEnv();
  const { processor } = chainConfig();
  return {
    processor,
    tapeOutRule: (limits) => tapeOutRule(op, processor, limits),
    typedData: (keeper, action, deadline) => authorityTypedData(op, keeper, action, deadline),
    relay: (keeper, action, deadline, signature) => relayAuthorityAction(op, keeper, action, deadline, signature),
    readRule: (keeper) => op.read<bigint>({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "rule" }),
    readWithdrawn: (keeper) => op.read<boolean>({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "withdrawn" }),
    now: () => new Date()
  };
}

type PublisherRow = {
  id: string; workspace_id: string; kind: "brand" | "creator"; name: string; website: string | null; x_handle: string | null;
  authority_wallet: string; limits: unknown; stale_days: number | string; keeper: string | null; home_circuit_id: string | null;
  rule_circuit_id: string | null; site_name: string | null; site_open: boolean; pending_limits: unknown; pending_rule_circuit_id: string | null;
  withdrawn_at: string | Date | null;
};

const json = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value);
const big = (value: string | null) => (value === null ? null : BigInt(value));

function toRecord(row: PublisherRow): PublisherRecord {
  const pendingLimits = row.pending_limits == null ? null : RuleLimitsSchema.parse(json(row.pending_limits));
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    kind: row.kind,
    name: row.name,
    website: row.website,
    xHandle: row.x_handle,
    authorityWallet: getAddress(row.authority_wallet),
    limits: RuleLimitsSchema.parse(json(row.limits)),
    staleDays: Number(row.stale_days),
    keeper: row.keeper ? getAddress(row.keeper) : null,
    homeCircuitId: big(row.home_circuit_id),
    ruleCircuitId: big(row.rule_circuit_id),
    siteName: row.site_name,
    siteOpen: Boolean(row.site_open),
    pendingRule: pendingLimits && row.pending_rule_circuit_id ? { circuitId: BigInt(row.pending_rule_circuit_id), limits: pendingLimits } : null,
    withdrawnAt: row.withdrawn_at ? new Date(row.withdrawn_at).toISOString() : null
  };
}

// The authority is the workspace owner's wallet; new publishers start on the strict preset.
export async function createPublisher(workspaceId: string, input: PublisherInput): Promise<PublisherRecord> {
  const parsed = PublisherInputSchema.parse(input);
  const sql = getDatabase();
  const owners = await sql`SELECT owner_wallet FROM workspaces WHERE id = ${workspaceId}` as Array<{ owner_wallet: string }>;
  if (!owners[0]) throw new HttpError(404, "Workspace not found.");
  const xHandle = parsed.xHandle ? "@" + parsed.xHandle.replace(/^@/, "") : null;
  const rows = await sql`
    INSERT INTO publishers (id, workspace_id, kind, name, website, x_handle, authority_wallet, limits)
    VALUES (${randomUUID()}, ${workspaceId}, ${parsed.kind}, ${parsed.name}, ${parsed.website ?? null}, ${xHandle}, ${owners[0].owner_wallet}, ${JSON.stringify(PRESETS.strict)}::jsonb)
    RETURNING *
  ` as PublisherRow[];
  return toRecord(rows[0]);
}

export async function getPublisher(id: string): Promise<PublisherRecord | null> {
  const rows = await getDatabase()`SELECT * FROM publishers WHERE id = ${id}` as PublisherRow[];
  return rows[0] ? toRecord(rows[0]) : null;
}

export async function listPublishers(workspaceId: string): Promise<PublisherRecord[]> {
  const rows = await getDatabase()`SELECT * FROM publishers WHERE workspace_id = ${workspaceId} ORDER BY created_at, id` as PublisherRow[];
  return rows.map(toRecord);
}

async function requirePublisher(id: string): Promise<PublisherRecord> {
  const publisher = await getPublisher(id);
  if (!publisher) throw new HttpError(404, "Publisher not found.");
  return publisher;
}

// Chain state in the publishers table. The lock is a 15-minute lease, so a crashed worker cannot hold
// a publisher forever; a second change while one runs is refused with 409.
export function publisherStore(): PublisherChainStore {
  return {
    async get(id) {
      const p = await requirePublisher(id);
      return { keeper: p.keeper, homeCircuitId: p.homeCircuitId, ruleCircuitId: p.ruleCircuitId, siteName: p.siteName, siteOpen: p.siteOpen };
    },
    async update(id, patch) {
      const has = (key: keyof PublisherChainState) => Object.prototype.hasOwnProperty.call(patch, key);
      await getDatabase()`
        UPDATE publishers SET
          keeper = CASE WHEN ${has("keeper")} THEN ${patch.keeper?.toLowerCase() ?? null} ELSE keeper END,
          home_circuit_id = CASE WHEN ${has("homeCircuitId")} THEN ${patch.homeCircuitId?.toString() ?? null} ELSE home_circuit_id END,
          rule_circuit_id = CASE WHEN ${has("ruleCircuitId")} THEN ${patch.ruleCircuitId?.toString() ?? null} ELSE rule_circuit_id END,
          site_name = CASE WHEN ${has("siteName")} THEN ${patch.siteName ?? null} ELSE site_name END,
          site_open = CASE WHEN ${has("siteOpen")} THEN ${patch.siteOpen ?? false} ELSE site_open END
        WHERE id = ${id}
      `;
    },
    async withLock(id, fn) {
      const sql = getDatabase();
      const token = randomUUID();
      const taken = await sql`
        UPDATE publishers SET lock_token = ${token}, lock_until = now() + interval '15 minutes'
        WHERE id = ${id} AND (lock_until IS NULL OR lock_until < now()) RETURNING id
      ` as unknown[];
      if (!taken.length) {
        await requirePublisher(id);
        throw new HttpError(409, "Another change to this publisher is running. Try again in a minute.");
      }
      try {
        return await fn();
      } finally {
        await sql`UPDATE publishers SET lock_token = NULL, lock_until = NULL WHERE id = ${id} AND lock_token = ${token}`;
      }
    }
  };
}

// A relay that reverts on the signature is the caller's mistake, not ours.
async function relayed(send: () => Promise<Hash>): Promise<Hash> {
  try {
    return await send();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/ExpiredSignature/.test(message)) throw new HttpError(400, "That signature has expired. Start the change again and sign it within the hour.");
    if (/BadSignature|NotAuthority/.test(message)) throw new HttpError(400, "That is not the publisher authority's signature for this change.");
    throw error;
  }
}

// A rule circuit Flusso taped out for these limits on this processor, if there is one. The keeper takes
// any circuit of the rule's shape, so one circuit serves every publisher asking for the same limits.
async function registeredRuleCircuit(processor: Address, limits: RuleLimits): Promise<bigint | null> {
  const rows = await getDatabase()`SELECT circuit_id FROM rule_circuits WHERE processor = ${processor.toLowerCase()} AND limits_key = ${canonicalLimits(limits)}` as Array<{ circuit_id: string | number }>;
  return rows[0] ? BigInt(String(rows[0].circuit_id)) : null;
}

async function registerRuleCircuit(processor: Address, limits: RuleLimits, circuitId: bigint): Promise<void> {
  await getDatabase()`
    INSERT INTO rule_circuits (processor, limits_key, circuit_id) VALUES (${processor.toLowerCase()}, ${canonicalLimits(limits)}, ${circuitId.toString()})
    ON CONFLICT (processor, limits_key) DO NOTHING
  `;
}

// Before onboarding, the limits are simply stored. After it, a new rule circuit is taped out and the
// limits wait, as pending, for the authority to sign SetRule; the rule in force does not change yet.
export async function setLimits(
  publisherId: string,
  limits: RuleLimits,
  chain?: RuleChain
): Promise<{ pendingRule: null } | { pendingRule: { circuitId: bigint; deadline: bigint; typedData: TypedDataDefinition } }> {
  const next = RuleLimitsSchema.parse(limits);
  return publisherStore().withLock(publisherId, async () => {
    const publisher = await requirePublisher(publisherId);
    if (publisher.withdrawnAt) throw new HttpError(409, "This publisher's circuit was withdrawn, so its rule can no longer change.");
    const sql = getDatabase();
    if (!publisher.keeper) {
      if (publisher.homeCircuitId !== null) throw new HttpError(409, "This publisher is being set up on X Layer; change the rule once that finishes.");
      await sql`UPDATE publishers SET limits = ${JSON.stringify(next)}::jsonb WHERE id = ${publisherId}`;
      return { pendingRule: null };
    }
    if (canonicalLimits(next) === canonicalLimits(publisher.limits)) {
      await sql`UPDATE publishers SET pending_limits = NULL, pending_rule_circuit_id = NULL WHERE id = ${publisherId}`;
      return { pendingRule: null };
    }
    const live = chain ?? liveRuleChain();
    const pending = publisher.pendingRule;
    let circuitId = pending && canonicalLimits(pending.limits) === canonicalLimits(next) ? pending.circuitId : null;
    if (circuitId === null) {
      circuitId = await registeredRuleCircuit(live.processor, next);
      if (circuitId === null) {
        // A new circuit costs Flusso BEM and OKB, so new ones are limited per publisher and in total per day.
        await takeQuota("rule-tapeout", publisherId, QUOTAS.ruleTapeOuts);
        circuitId = await live.tapeOutRule(next);
        await registerRuleCircuit(live.processor, next, circuitId);
      }
      await sql`UPDATE publishers SET pending_limits = ${JSON.stringify(next)}::jsonb, pending_rule_circuit_id = ${circuitId.toString()} WHERE id = ${publisherId}`;
    }
    const deadline = BigInt(Math.floor(live.now().getTime() / 1000) + SIGNATURE_SECONDS);
    return { pendingRule: { circuitId, deadline, typedData: await live.typedData(publisher.keeper, { kind: "SetRule", circuitId }, deadline) } };
  });
}

// Relays the signed SetRule, then makes the pending limits the rule in force. If the chain already has
// the new rule (a retry after a crash), nothing is relayed and the hash is null.
export async function confirmRuleChange(publisherId: string, circuitId: bigint, deadline: bigint, signature: Hex, chain?: RuleChain): Promise<Hash | null> {
  return publisherStore().withLock(publisherId, async () => {
    const publisher = await requirePublisher(publisherId);
    const keeper = publisher.keeper;
    if (!keeper) throw new HttpError(409, "This publisher is not on X Layer yet.");
    if (!publisher.pendingRule || publisher.pendingRule.circuitId !== circuitId) {
      throw new HttpError(409, `There is no pending rule change for circuit #${circuitId}.`);
    }
    const live = chain ?? liveRuleChain();
    const hash = (await live.readRule(keeper)) === circuitId
      ? null
      : await relayed(() => live.relay(keeper, { kind: "SetRule", circuitId }, deadline, signature));
    await getDatabase()`
      UPDATE publishers SET limits = pending_limits, rule_circuit_id = ${circuitId.toString()}, pending_limits = NULL, pending_rule_circuit_id = NULL
      WHERE id = ${publisherId}
    `;
    return hash;
  });
}

export async function withdrawTypedData(publisherId: string, chain?: RuleChain): Promise<{ deadline: bigint; typedData: TypedDataDefinition }> {
  const publisher = await requirePublisher(publisherId);
  if (!publisher.keeper) throw new HttpError(409, "This publisher is not on X Layer yet, so there is no circuit to withdraw.");
  if (publisher.withdrawnAt) throw new HttpError(409, "This publisher's circuit was already withdrawn.");
  const live = chain ?? liveRuleChain();
  const deadline = BigInt(Math.floor(live.now().getTime() / 1000) + SIGNATURE_SECONDS);
  return { deadline, typedData: await live.typedData(publisher.keeper, { kind: "WithdrawCircuit" }, deadline) };
}

// Hands the home circuit (and with it the site) to the authority; Flusso can no longer check or publish.
export async function confirmWithdraw(publisherId: string, deadline: bigint, signature: Hex, chain?: RuleChain): Promise<Hash | null> {
  return publisherStore().withLock(publisherId, async () => {
    const publisher = await requirePublisher(publisherId);
    const keeper = publisher.keeper;
    if (!keeper) throw new HttpError(409, "This publisher is not on X Layer yet, so there is no circuit to withdraw.");
    if (publisher.withdrawnAt) return null;
    const live = chain ?? liveRuleChain();
    const hash = (await live.readWithdrawn(keeper)) ? null : await relayed(() => live.relay(keeper, { kind: "WithdrawCircuit" }, deadline, signature));
    await getDatabase()`UPDATE publishers SET withdrawn_at = now() WHERE id = ${publisherId}`;
    return hash;
  });
}
