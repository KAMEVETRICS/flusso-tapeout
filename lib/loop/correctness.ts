// The correctness checks behind the measurements (spec §6.5): statements the claim list missed, and
// any left after they were taken out, are added and checked against the sources; numbers must match
// their quotes; a second model from another provider must agree; and the sources of the claims that
// pass are archived. A claim that fails a check counts as unsupported, so the rule circuit sends it
// through REPAIR and STRIP like any other.
import { createHash } from "node:crypto";
import type { Generator } from "../agent/reasoning-agent";
import { assetText } from "../editorial-policy";
import { summarizeProof } from "../proof";
import type { Claim, DeliveryPack, SourceDocument } from "../schemas";
import { sectionContaining, splitIntoSections } from "../sections";
import type { SourceSection } from "../sections";
import { statementKey } from "../text-match";
import { applyVerification, localClaimEvidence, MAX_LOCAL_VERIFIED_CLAIMS, type EvidenceDocument, type WebVerificationResult } from "../web-verification";
import { sectionHash } from "./archive";
import { unmatchedNumbers } from "./number-check";
import { findLeftovers, findMissedClaims, secondOpinions } from "./second-model";
import type { MissedClaim } from "./second-model";

export type CorrectnessDeps = {
  generate: Generator;
  // The provider's evidence judge, as in the verification stage.
  judge: (pack: DeliveryPack, claims: Claim[], documents: EvidenceDocument[]) => Promise<WebVerificationResult[]>;
  // Returns the snapshot URL, or null when the capture failed.
  archive: (url: string) => Promise<string | null>;
};

// Matches lib/proof.ts: an unsupported claim never shows more than 49% confidence.
const UNSUPPORTED_CONFIDENCE_CAP = 49;
const ARCHIVE_CONCURRENCY = 3;
const MISSED_ID = /^claim-missed-(\d+)$/;

const rereadHash = (asset: DeliveryPack["assets"][number]) => createHash("sha256").update(assetText(asset)).digest("hex");
const isRemoved = (claim: Claim) => claim.resolutionStatus === "repaired" && claim.repairAction === "removed";
// Claims that currently count as backed by a source.
const isBacked = (claim: Claim) => !isRemoved(claim) && (claim.status === "supported" || claim.status === "time-sensitive");
// The first model decided which claims are time-sensitive, but it never saw a statement found later,
// or the words REPAIR gave a claim. The second model decides about those.
const isInNewWords = (claim: Claim) => claim.origin === "missed-claim-check" || Boolean(claim.replacedTexts?.length);
const supportingQuotes = (claim: Claim) => claim.evidence.filter((evidence) => evidence.stance === "supports");

function failed(claim: Claim, recommendation: string, checkedAt: string): Claim {
  return {
    ...claim,
    status: "unsupported",
    resolutionStatus: "unresolved",
    repairAction: null,
    confidence: Math.min(claim.confidence, UNSUPPORTED_CONFIDENCE_CAP),
    recommendation,
    checkedAt
  };
}

function listNumbers(values: string[]) {
  return values.length === 1 ? values[0] : values.slice(0, -1).join(", ") + " and " + values[values.length - 1];
}

function checkNumbers(claim: Claim, checkedAt: string): Claim {
  if (!isBacked(claim)) return claim;
  const missing = unmatchedNumbers(claim.text, supportingQuotes(claim).map((evidence) => evidence.quote).join("\n"));
  if (!missing.length) return claim;
  return failed(claim, "The claim states " + listNumbers(missing) + ", which its quoted source does not say. Quote a passage that states " + (missing.length === 1 ? "it" : "them") + ", or remove the number.", checkedAt);
}

function addMissed(claims: Claim[], missed: MissedClaim[], checkedAt: string): Claim[] {
  const known = new Set(claims.filter((claim) => !isRemoved(claim)).map((claim) => statementKey(claim.text)));
  let next = 1 + Math.max(0, ...claims.map((claim) => Number(MISSED_ID.exec(claim.id)?.[1] ?? 0)));
  const added: Claim[] = [];
  for (const item of missed) {
    const key = statementKey(item.text);
    if (known.has(key)) continue;
    known.add(key);
    added.push({
      id: "claim-missed-" + next++,
      text: item.text,
      contentUsedIn: item.assetId,
      claimKind: "unclassified",
      evidence: [],
      checkedAt,
      confidence: 0,
      status: "unsupported",
      recommendation: "The missed-claim check found this statement in the content with no source behind it. Back it with a quote from a source, or remove it.",
      resolutionStatus: "unresolved",
      repairAction: null,
      repairNote: "",
      repairedAt: null,
      origin: "missed-claim-check"
    });
  }
  return added.length ? [...claims, ...added] : claims;
}

// What was taken out of the posts and may still be there in other words: removed claims. A replaced
// claim's old words are checked word for word when it is repaired; hunting their other wordings
// flagged true sentences out of context and gutted posts. A statement a current claim makes hasn't
// been taken out.
function takenOutStatements(claims: Claim[]): string[] {
  const seen = new Set(claims.filter((claim) => !isRemoved(claim)).map((claim) => statementKey(claim.text)));
  return claims.filter(isRemoved).map((claim) => claim.text).filter((text) => {
    const key = statementKey(text);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Each backed claim gets its first supporting source archived (each URL once per run) and the hash
// of the section holding its quote. A claim already holding a snapshot keeps it.
async function archiveClaims(claims: Claim[], sources: SourceDocument[], archive: CorrectnessDeps["archive"]): Promise<Claim[]> {
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const sectionsById = new Map<string, SourceSection[]>();
  const targets = claims.map((claim) => {
    if (!isBacked(claim) || claim.archive?.snapshotUrl) return null;
    const evidence = supportingQuotes(claim)[0];
    if (!evidence) return null;
    const source = sourceById.get(evidence.sourceId);
    if (source && !sectionsById.has(source.id)) sectionsById.set(source.id, splitIntoSections(source));
    const section = source ? sectionContaining(sectionsById.get(source.id)!, evidence.quote) : undefined;
    return {
      url: source?.url && /^https?:\/\//i.test(source.url) ? source.url : null,
      sectionHash: sectionHash(section?.text ?? evidence.quote)
    };
  });

  const urls = [...new Set(targets.flatMap((target) => (target?.url ? [target.url] : [])))];
  const snapshots = new Map(await mapLimited(urls, ARCHIVE_CONCURRENCY, async (url) => [url, await archive(url)] as const));
  return claims.map((claim, index) => {
    const target = targets[index];
    if (!target) return claim;
    return { ...claim, archive: { snapshotUrl: target.url ? snapshots.get(target.url) ?? null : null, sectionHash: target.sectionHash } };
  });
}

// The second model reads each post once for every version of its text, and looks in every post for
// what was taken out: a post nobody rewrote can still make it in other words. What it finds is
// checked like any claim: against the campaign's own sources here, then by the number check and the
// second opinion. A statement no source backs stays unsupported.
async function checkMissedClaims(pack: DeliveryPack, deps: CorrectnessDeps, checkedAt: string): Promise<DeliveryPack> {
  const unread = pack.assets.filter((asset) => asset.rereadHash !== rereadHash(asset));
  const before = pack.proofReport.claims;
  const read = addMissed(before, await findMissedClaims(unread, before, deps.generate), checkedAt);
  const claims = addMissed(read, await findLeftovers(pack.assets, read, takenOutStatements(read), deps.generate), checkedAt);
  const known = new Set(before.map((claim) => claim.id));
  const added = claims.filter((claim) => !known.has(claim.id));
  if (!unread.length && !added.length) return pack;
  const assets = linkClaims(pack.assets, added).map((asset) => ({ ...asset, rereadHash: rereadHash(asset) }));
  let current: DeliveryPack = { ...pack, assets, proofReport: summarizeProof(claims) };
  for (let start = 0; start < added.length; start += MAX_LOCAL_VERIFIED_CLAIMS) {
    const batch = added.slice(start, start + MAX_LOCAL_VERIFIED_CLAIMS);
    const documents = localClaimEvidence(batch, current.sources);
    if (!documents.length) continue;
    const results = await deps.judge(current, batch, documents);
    current = applyVerification(current, results, documents, checkedAt, null, new Set(batch.map((claim) => claim.id))).pack;
  }
  return current;
}

export async function runCorrectnessChecks(original: DeliveryPack, deps: CorrectnessDeps): Promise<DeliveryPack> {
  const checkedAt = new Date().toISOString();
  const pack = await checkMissedClaims(original, deps, checkedAt);
  let claims = pack.proofReport.claims.map((claim) => checkNumbers(claim, checkedAt));

  // A claim keeps its second opinion until its text changes (REPAIR writes a new claim without one).
  const toAsk = claims.filter((claim) => isBacked(claim) && !claim.secondOpinion);
  const opinions = new Map((await secondOpinions(toAsk, pack.sources, deps.generate)).map((opinion) => [opinion.claimId, opinion]));
  claims = claims.map((claim) => {
    const opinion = opinions.get(claim.id);
    if (!opinion) return claim;
    const recorded: Claim = { ...claim, secondOpinion: { agrees: opinion.agrees, reason: opinion.reason, model: opinion.model } };
    if (!opinion.agrees) return failed(recorded, "A second model (" + opinion.model + ") does not agree that the quote supports this claim: " + opinion.reason, checkedAt);
    if (!opinion.timeSensitive || !isInNewWords(claim)) return recorded;
    return {
      ...recorded,
      status: "time-sensitive",
      resolutionStatus: "unresolved",
      repairAction: null,
      recommendation: "A second model (" + opinion.model + ") says this claim gives a detail that is likely to change."
    };
  });

  claims = await archiveClaims(claims, pack.sources, deps.archive);
  return { ...pack, proofReport: summarizeProof(claims) };
}

// A missed claim is linked from its post like any governance claim, so REPAIR and STRIP find it there.
function linkClaims(assets: DeliveryPack["assets"], added: Claim[]): DeliveryPack["assets"] {
  if (!added.length) return assets;
  return assets.map((asset) => {
    const ids = added.filter((claim) => claim.contentUsedIn === asset.id && !asset.linkedClaims.includes(claim.id)).map((claim) => claim.id);
    return ids.length ? { ...asset, linkedClaims: [...asset.linkedClaims, ...ids] } : asset;
  });
}
