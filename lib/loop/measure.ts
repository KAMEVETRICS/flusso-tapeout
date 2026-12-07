// A campaign's measurements for one check (spec §6.3): computed by code from the stored campaign,
// never by a model. The rule circuit decides on these.
import type { CheckMeasurements } from "../circuit/encoding";
import { summarizeProof } from "../proof";
import type { Claim, DeliveryPack, SourceDocument } from "../schemas";

const DAY_MS = 86_400_000;

// The publisher's own pages and documents, or a primary document, count as primary sources.
export function isPrimarySource(source: SourceDocument): boolean {
  return source.authority === "first-party" || source.authority === "user-supplied" || source.sourceType === "primary-doc";
}

// Fetched more than staleDays before now.
export function isStaleSource(source: SourceDocument, options: { now: Date; staleDays: number }): boolean {
  return Date.parse(source.fetchedAt) < options.now.getTime() - options.staleDays * DAY_MS;
}

export const isRemovedClaim = (claim: Claim) => claim.resolutionStatus === "repaired" && claim.repairAction === "removed";
const isFactual = (claim: Claim) => claim.status !== "editorial";

// The claims the measurements look at: factual ones that are still in the content.
export function remainingFactualClaims(claims: Claim[]): Claim[] {
  return claims.filter((claim) => isFactual(claim) && !isRemovedClaim(claim));
}

export function measureCampaign(pack: Pick<DeliveryPack, "proofReport" | "sources" | "agentPlan">, options: { now: Date; staleDays: number }): CheckMeasurements {
  const counts = summarizeProof(pack.proofReport.claims);
  const sourceById = new Map(pack.sources.map((source) => [source.id, source]));

  let missingPrimary = false;
  let stale = false;
  for (const claim of remainingFactualClaims(pack.proofReport.claims)) {
    const cited = claim.evidence.map((evidence) => sourceById.get(evidence.sourceId)).filter((source): source is SourceDocument => Boolean(source));
    if (cited.length && !cited.some(isPrimarySource)) missingPrimary = true;
    if (cited.some((source) => isStaleSource(source, options))) stale = true;
  }

  return {
    unsupported: counts.unsupported,
    conflicts: counts.conflicts,
    timeSensitive: counts.timeSensitive,
    missingPrimary,
    stale,
    // Older packs may lack the field entirely; no plan either way means the agent did not run.
    agentMissing: pack.agentPlan == null
  };
}
