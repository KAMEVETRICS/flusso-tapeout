// What a published receipt says (spec §6.9), built from the stored campaign. Only the claims that
// remain are shown; removed claims are counted by reason and never quoted, because they were never
// published. Nothing about payment is included: that is between the customer and Flusso.
import type { Address, Hex } from "viem";
import { CHECK_INPUT_VERSION, type CheckMeasurements, type Decision } from "../circuit/encoding";
import { toHex } from "../circuit/netlist";
import { buildRuleNetlist, type RuleLimits } from "../circuit/rule";
import { assetBodyText } from "../deliverable-text";
import { statementKey } from "../text-match";
import { isSameSiteFamily } from "../discovery-helpers";
import { isRemovedClaim, remainingFactualClaims } from "../loop/measure";
import type { CheckRecord } from "../loop/run-loop";
import type { DeliveryPack } from "../schemas";
import { deliverableHashes } from "./hash";

export type ReceiptPublisher = { name: string; website: string | null; xHandle: string | null; kind: "brand" | "creator"; wallet: Address };
export type ReceiptClaim = {
  text: string;
  quote: string;
  sourceTitle: string;
  sourceUrl: string;
  snapshotUrl: string | null;
  sectionHash: string;
  status: string;
  secondModelAgrees: boolean | null;
};
export type ReceiptChain = { processor: Address; keeper: Address; ruleCircuitId: string; checkInputVersion: 1; rpcUrl: string };
export type ReceiptModel = {
  version: 1;
  campaignId: string;
  publisher: ReceiptPublisher;
  subject: string;
  subjectIsPublisher: boolean;
  goal: string;
  dates: { created: string; published: string };
  claims: ReceiptClaim[];
  changed: { replaced: number; removedByReason: Record<string, number> };
  decisions: { statement: string; evidence: string[] }[];
  limits: RuleLimits;
  checks: { attempt: number; measurements: CheckMeasurements; inputBits: number[]; decision: Decision; txHash: string }[];
  // ruleNetlist is the netlist the stated limits build; the verifier compares it with the chain's.
  chain: ReceiptChain & { ruleNetlist: Hex };
  deliverables: { id: string; platform: string; full: Hex; textOnly: Hex }[];
};

export type ReceiptInput = {
  campaignId: string;
  pack: DeliveryPack;
  publisher: ReceiptPublisher;
  subject: string;
  checks: CheckRecord[];
  limits: RuleLimits;
  chain: ReceiptChain;
  createdAt: string;
  publishedAt: string;
};

// Why a removed claim was taken out, from the status it had when removed.
const REMOVAL_REASONS: Record<string, string> = {
  unsupported: "unsupported",
  conflict: "conflicting evidence",
  "time-sensitive": "time-sensitive",
  supported: "stale or secondary sources only",
  editorial: "editorial"
};

function isSubjectThePublisher(subject: string, publisher: ReceiptPublisher, briefWebsite: string) {
  if (subject.trim().toLowerCase() === publisher.name.trim().toLowerCase()) return true;
  return Boolean(publisher.website && briefWebsite && isSameSiteFamily(briefWebsite, publisher.website));
}

export function buildReceiptModel(input: ReceiptInput): ReceiptModel {
  const { pack, publisher, chain } = input;
  const sourceById = new Map(pack.sources.map((source) => [source.id, source]));
  const all = pack.proofReport.claims;

  // REPAIR can give several claims the same words. A supported claim is listed once; the others count
  // towards the rule, and the verifier compares their numbers with the last check, so each stays.
  const listed = new Set<string>();
  const claims = remainingFactualClaims(all).filter((claim) => {
    if (claim.status !== "supported") return true;
    const key = statementKey(claim.text);
    if (listed.has(key)) return false;
    listed.add(key);
    return true;
  }).map((claim): ReceiptClaim => {
    const evidence = claim.evidence.find((entry) => entry.stance === "supports") ?? claim.evidence[0];
    const source = evidence ? sourceById.get(evidence.sourceId) : undefined;
    return {
      text: claim.text,
      quote: evidence?.quote ?? "",
      sourceTitle: source?.title ?? "",
      sourceUrl: source?.url ?? "",
      snapshotUrl: claim.archive?.snapshotUrl ?? null,
      sectionHash: claim.archive?.sectionHash ?? "",
      status: claim.status,
      secondModelAgrees: claim.secondOpinion ? claim.secondOpinion.agrees : null
    };
  });

  const removedByReason: Record<string, number> = {};
  for (const claim of all.filter(isRemovedClaim)) {
    const reason = REMOVAL_REASONS[claim.status] ?? claim.status;
    removedByReason[reason] = (removedByReason[reason] ?? 0) + 1;
  }

  return {
    version: 1,
    campaignId: input.campaignId,
    publisher: { name: publisher.name, website: publisher.website, xHandle: publisher.xHandle, kind: publisher.kind, wallet: publisher.wallet },
    subject: input.subject,
    subjectIsPublisher: isSubjectThePublisher(input.subject, publisher, pack.brief.website),
    goal: pack.brief.goal,
    dates: { created: input.createdAt, published: input.publishedAt },
    claims,
    changed: {
      replaced: all.filter((claim) => claim.resolutionStatus === "repaired" && claim.repairAction === "replaced-with-supported").length,
      removedByReason
    },
    decisions: (pack.agentPlan?.decisions ?? [])
      .filter((decision) => decision.status === "accepted")
      .map((decision) => ({ statement: decision.statement, evidence: [...decision.evidenceIds] })),
    limits: { ...input.limits },
    checks: input.checks.map((check) => ({
      attempt: check.attempt,
      measurements: { ...check.measurements },
      inputBits: [...check.inputBits],
      decision: check.output.decision,
      txHash: check.txHash
    })),
    chain: {
      processor: chain.processor,
      keeper: chain.keeper,
      ruleCircuitId: chain.ruleCircuitId,
      checkInputVersion: CHECK_INPUT_VERSION,
      rpcUrl: chain.rpcUrl,
      ruleNetlist: toHex(buildRuleNetlist(input.limits).netlist)
    },
    deliverables: pack.assets.map((asset) => ({ id: asset.id, platform: asset.platform, ...deliverableHashes(assetBodyText(asset)) }))
  };
}
