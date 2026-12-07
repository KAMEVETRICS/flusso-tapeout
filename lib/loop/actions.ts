// What Flusso does for each circuit decision (spec §6.4). REPAIR and STRIP act on the fail flags the
// circuit returned. A provider or network error propagates, so the loop can run the action again
// later without spending a check; an action that ran but changed nothing says so in its summary.
import type { CircuitOutput, Decision } from "../circuit/encoding";
import type { RuleLimits } from "../circuit/rule";
import { ClaimRepairError } from "../claim-repair";
import { isSameSiteFamily } from "../discovery-helpers";
import { threadOverlongXPost, type EditorialIssue } from "../editorial-policy";
import { EditorialRepairError, issuesToRepairIn, rewrittenPostIds, thinRewriteIssues } from "../editorial-repair";
import { summarizeProof, withoutCorrectnessChecks } from "../proof";
import type { ClaimResolutionMode, ContentGenerationProvider } from "../provider";
import type { Claim, DeliveryPack, SourceDocument } from "../schemas";
import { sectionContaining, splitIntoSections } from "../sections";
import { excerptAppearsIn } from "../text-match";
import { applyVerification, localClaimEvidence, type EvidenceDocument } from "../web-verification";
import { isPrimarySource, isRemovedClaim, isStaleSource, remainingFactualClaims } from "./measure";

export type ActionResult = { pack: DeliveryPack; summary: string };
export type LoopActions = {
  repair(pack: DeliveryPack, out: CircuitOutput): Promise<ActionResult>;
  strip(pack: DeliveryPack, out: CircuitOutput): Promise<ActionResult>;
};
export type LoopActionDeps = {
  provider: Pick<ContentGenerationProvider, "resolveClaims" | "judgeEvidence" | "repairEditorialIssues">;
  // Must return the same kind of text as the original capture, or a source whose fetchStatus is not
  // "fetched" when the page cannot be read.
  refetch: (source: SourceDocument) => Promise<SourceDocument>;
  findEvidence: (claims: Claim[], brand: string) => Promise<EvidenceDocument[]>;
  // Runs the evidence agent again and regenerates the campaign with its plan.
  regenerate: (pack: DeliveryPack) => Promise<DeliveryPack>;
  limits: RuleLimits;
  staleDays: number;
  now: () => Date;
};

// Pages a plain re-scrape reproduces; uploads, notes, structured data and site indexes are not.
const REFETCHABLE = new Set<SourceDocument["sourceType"]>(["website", "primary-doc", "competitor", "search-result", "web-search"]);
const isBacked = (claim: Claim) => claim.status === "supported" || claim.status === "time-sensitive";
const plural = (count: number, one: string, many = one + "s") => count + " " + (count === 1 ? one : many);

function expectDecision(out: CircuitOutput, expected: Decision) {
  if (out.decision !== expected) throw new Error("the " + expected + " action ran for a " + out.decision + " decision");
}

// The claims causing failClaims: every open unsupported or conflicting claim in a category over its
// limit, and the time-sensitive claims beyond the limit, least confident first. A category within
// its limit is the publisher's choice and is left alone.
function claimTargets(claims: Claim[], limits: RuleLimits) {
  const open = claims.filter((claim) => claim.resolutionStatus === "unresolved");
  const over = (count: number, max: RuleLimits["maxUnsupported"]) => max !== "any" && count > max;
  const unsupported = open.filter((claim) => claim.status === "unsupported");
  const conflicts = open.filter((claim) => claim.status === "conflict");
  const timeSensitive = open.filter((claim) => claim.status === "time-sensitive");
  const excess = limits.maxTimeSensitive === "any" ? 0 : Math.max(0, timeSensitive.length - limits.maxTimeSensitive);
  return {
    unsupported: over(unsupported.length, limits.maxUnsupported) ? unsupported : [],
    conflicts: over(conflicts.length, limits.maxConflicts) ? conflicts : [],
    timeSensitive: [...timeSensitive].sort((a, b) => a.confidence - b.confidence).slice(0, excess)
  };
}

const issueCodes = (issues: EditorialIssue[]) => [...new Set(issues.map((issue) => issue.code))].join(", ");

export function createLoopActions(deps: LoopActionDeps): LoopActions {
  const staleness = () => ({ now: deps.now(), staleDays: deps.staleDays });

  // The posts a claim fix rewrote, checked again: an X post now over 280 characters becomes a thread,
  // and any other hard editorial issue, or a post the fix left without its point, gets one repair.
  // A repair that leaves more issues is not used.
  // The loop's next check reads whatever this returns, so new wording is always checked.
  async function recheckRewrites(before: DeliveryPack, after: DeliveryPack): Promise<{ pack: DeliveryPack; note: string }> {
    const ids = rewrittenPostIds(before.assets, after.assets);
    if (!ids.size) return { pack: after, note: "" };
    const threaded = { ...after, assets: after.assets.map((asset) => (ids.has(asset.id) ? threadOverlongXPost(asset) : asset)) };
    const issuesIn = (next: DeliveryPack) => [...issuesToRepairIn(next, ids), ...thinRewriteIssues(before.assets, next.assets, ids)];
    const issues = issuesIn(threaded);
    if (!issues.length) return { pack: threaded, note: "" };
    const found = "Editorial: " + plural(issues.length, "issue") + " in rewritten posts (" + issueCodes(issues) + ")";
    let repaired: DeliveryPack;
    try {
      repaired = await deps.provider.repairEditorialIssues(threaded, issues);
    } catch (error) {
      if (!(error instanceof EditorialRepairError)) throw error;
      return { pack: threaded, note: found + "; not repaired (" + error.message + ")." };
    }
    const left = issuesIn(repaired);
    if (left.length > issues.length) return { pack: threaded, note: found + "; the repair left more, so it was not used." };
    return { pack: repaired, note: found + (left.length ? "; " + left.length + " left after repair (" + issueCodes(left) + ")." : "; repaired.") };
  }

  // Runs the provider on the claims and says what became of each one.
  async function resolve(pack: DeliveryPack, claimIds: string[], mode: ClaimResolutionMode, label: string): Promise<ActionResult> {
    let next: DeliveryPack;
    try {
      next = await deps.provider.resolveClaims(pack, { claimIds, mode });
    } catch (error) {
      if (!(error instanceof ClaimRepairError)) throw error;
      return { pack, summary: label + "; no post could be rewritten (" + error.failures.slice(0, 3).join("; ") + ")." };
    }
    const before = new Map(pack.proofReport.claims.map((claim) => [claim.id, claim]));
    const after = new Map(next.proofReport.claims.map((claim) => [claim.id, claim]));
    let rewritten = 0;
    let removed = 0;
    let open = 0;
    for (const id of claimIds) {
      const now = after.get(id);
      // A claim this call resolved carries a new repair time.
      const changed = now?.resolutionStatus === "repaired" && now.repairedAt !== before.get(id)?.repairedAt;
      if (changed && now.repairAction === "removed") removed += 1;
      else if (changed) rewritten += 1;
      else open += 1;
    }
    const outcome = [
      rewritten ? rewritten + " rewritten with supported wording" : "",
      removed ? removed + " removed" : "",
      open ? open + " still open" : ""
    ].filter(Boolean).join(", ");
    const checked = await recheckRewrites(pack, next);
    return { pack: checked.pack, summary: label + "; " + outcome + "." + (checked.note ? " " + checked.note : "") };
  }

  async function fixClaims(pack: DeliveryPack, mode: ClaimResolutionMode): Promise<ActionResult> {
    const { unsupported, conflicts, timeSensitive } = claimTargets(pack.proofReport.claims, deps.limits);
    const ids = [...unsupported, ...conflicts, ...timeSensitive].map((claim) => claim.id);
    if (!ids.length) return { pack, summary: "Claims: none over the publisher's limits." };
    const kinds = ([[unsupported.length, "unsupported"], [conflicts.length, "conflicting"], [timeSensitive.length, "time-sensitive"]] as const)
      .filter(([count]) => count)
      .map(([count, kind]) => count + " " + kind)
      .join(", ");
    return resolve(pack, ids, mode, "Claims: " + ids.length + " sent to " + (mode === "remove" ? "strip" : "repair") + " (" + kinds + ")");
  }

  // Re-fetches each stale cited source. A quote missing from the new text no longer backs its claim.
  async function refreshStale(pack: DeliveryPack): Promise<{ pack: DeliveryPack; parts: string[] }> {
    const cited = new Set(remainingFactualClaims(pack.proofReport.claims).flatMap((claim) => claim.evidence.map((evidence) => evidence.sourceId)));
    const stale = pack.sources.filter((source) => cited.has(source.id) && isStaleSource(source, staleness()));
    if (!stale.length) return { pack, parts: [] };

    const fresh = new Map<string, SourceDocument>();
    const failed: string[] = [];
    const skipped: string[] = [];
    for (const source of stale) {
      if (!REFETCHABLE.has(source.sourceType) || !/^https?:\/\//i.test(source.url ?? "")) {
        skipped.push(source.id + " (" + source.sourceType + ")");
        continue;
      }
      const document = await deps.refetch(source);
      if (document.fetchStatus === "fetched" && document.wordCount > 0) {
        fresh.set(source.id, { ...document, id: source.id, sourceType: source.sourceType, authority: source.authority });
      } else {
        failed.push(source.id + ": " + (document.failureReason || document.extractedText.slice(0, 120)));
      }
    }

    let lostQuotes = 0;
    let nowUnsupported = 0;
    const checkedAt = deps.now().toISOString();
    const claims = pack.proofReport.claims.map((claim): Claim => {
      if (isRemovedClaim(claim) || !claim.evidence.some((evidence) => fresh.has(evidence.sourceId))) return claim;
      let lostFrom: SourceDocument | null = null;
      const evidence = claim.evidence.flatMap((entry) => {
        const document = fresh.get(entry.sourceId);
        if (!document) return [entry];
        if (!excerptAppearsIn(entry.quote, document.extractedText)) {
          lostFrom = document;
          return [];
        }
        return [{ ...entry, sectionId: sectionContaining(splitIntoSections(document), entry.quote)?.id ?? "" }];
      });
      // The section text changed, so the archive record is made again; the second opinion stands
      // while the quotes it read are all still there.
      const { archive: _archive, ...unarchived } = claim;
      const lost = claim.evidence.length - evidence.length;
      if (!lost) return { ...unarchived, evidence };
      lostQuotes += lost;
      const stillBacked = claim.status === "conflict"
        ? evidence.some((entry) => entry.stance === "conflicts")
        : !isBacked(claim) || evidence.some((entry) => entry.stance === "supports");
      if (stillBacked) return { ...withoutCorrectnessChecks(claim), evidence };
      nowUnsupported += 1;
      const source = lostFrom as SourceDocument | null;
      return {
        ...withoutCorrectnessChecks(claim),
        evidence,
        status: "unsupported",
        resolutionStatus: "unresolved",
        repairAction: null,
        confidence: Math.min(claim.confidence, 49),
        checkedAt,
        recommendation: "Re-fetched on " + checkedAt.slice(0, 10) + ", " + (source?.title ?? "the source") + " no longer contains the quoted passage. Quote a current source, or remove the claim."
      };
    });

    const parts: string[] = [];
    if (fresh.size) {
      parts.push("re-fetched " + plural(fresh.size, "stale source") + (lostQuotes
        ? "; " + plural(lostQuotes, "quote") + " no longer " + (lostQuotes === 1 ? "appears" : "appear") +
          (nowUnsupported ? ", so " + plural(nowUnsupported, "claim") + (nowUnsupported === 1 ? " is" : " are") + " now unsupported" : "")
        : ""));
    }
    if (failed.length) parts.push("could not re-fetch " + plural(failed.length, "stale source") + " (" + failed.join("; ") + ")");
    if (skipped.length) parts.push(plural(skipped.length, "stale source") + " cannot be re-fetched (" + skipped.join(", ") + ")");
    if (!fresh.size) return { pack, parts };
    return {
      pack: { ...pack, sources: pack.sources.map((source) => fresh.get(source.id) ?? source), proofReport: summarizeProof(claims) },
      parts
    };
  }

  // Looks for the publisher's own pages backing each claim that only secondary sources back.
  async function findPrimary(pack: DeliveryPack): Promise<{ pack: DeliveryPack; parts: string[] }> {
    const sourceById = new Map(pack.sources.map((source) => [source.id, source]));
    const targets = remainingFactualClaims(pack.proofReport.claims).filter((claim) => {
      const cited = claim.evidence.map((evidence) => sourceById.get(evidence.sourceId)).filter((source): source is SourceDocument => Boolean(source));
      return isBacked(claim) && cited.length > 0 && !cited.some(isPrimarySource);
    });
    if (!targets.length) return { pack, parts: [] };

    const documents = [
      ...localClaimEvidence(targets, pack.sources.filter(isPrimarySource)),
      ...(await deps.findEvidence(targets, pack.brief.brand)).filter((document) => isSameSiteFamily(document.url, pack.brief.website))
    ];
    const notFound = "no primary source found for " + plural(targets.length, "claim") + " backed only by secondary sources";
    if (!documents.length) return { pack, parts: [notFound] };

    const results = await deps.provider.judgeEvidence(pack, targets, documents);
    const before = new Map(targets.map((claim) => [claim.id, claim]));
    const verified = applyVerification(pack, results, documents, deps.now().toISOString(), null, new Set(before.keys()));
    // A supported verdict marks the claim supported; a time-sensitive claim is still time-sensitive.
    const claims = verified.pack.proofReport.claims.map((claim): Claim =>
      before.get(claim.id)?.status === "time-sensitive" && claim.status === "supported" ? { ...claim, status: "time-sensitive" } : claim
    );
    const parts = [verified.supported
      ? "found a primary source for " + verified.supported + " of " + plural(targets.length, "claim") + " backed only by secondary sources"
      : notFound];
    if (verified.contradicted) parts.push("a primary source contradicts " + plural(verified.contradicted, "claim"));
    return { pack: { ...verified.pack, proofReport: summarizeProof(claims) }, parts };
  }

  async function repairSources(pack: DeliveryPack): Promise<ActionResult> {
    let current = pack;
    const parts: string[] = [];
    if (!deps.limits.allowStale) {
      const refreshed = await refreshStale(current);
      current = refreshed.pack;
      parts.push(...refreshed.parts);
    }
    if (deps.limits.requirePrimary) {
      const found = await findPrimary(current);
      current = found.pack;
      parts.push(...found.parts);
    }
    return { pack: current, summary: "Sources: " + (parts.join("; ") || "nothing to repair") + "." };
  }

  // Removes the claims whose only evidence is stale or secondary; a claim with fresh evidence as
  // well keeps it and loses the stale quotes.
  async function stripSources(pack: DeliveryPack): Promise<ActionResult> {
    const sourceById = new Map(pack.sources.map((source) => [source.id, source]));
    const staleIds = new Set(deps.limits.allowStale ? [] : pack.sources.filter((source) => isStaleSource(source, staleness())).map((source) => source.id));
    let trimmed = 0;
    const targets: string[] = [];
    const claims = pack.proofReport.claims.map((claim): Claim => {
      if (isRemovedClaim(claim) || claim.status === "editorial") return claim;
      const fresh = claim.evidence.filter((evidence) => !staleIds.has(evidence.sourceId));
      const dropsStale = fresh.length < claim.evidence.length;
      const cited = fresh.map((evidence) => sourceById.get(evidence.sourceId)).filter((source): source is SourceDocument => Boolean(source));
      const secondaryOnly = deps.limits.requirePrimary && cited.length > 0 && !cited.some(isPrimarySource);
      if ((dropsStale && !fresh.some((evidence) => evidence.stance === "supports")) || secondaryOnly) {
        targets.push(claim.id);
        return claim;
      }
      if (!dropsStale) return claim;
      trimmed += 1;
      return { ...withoutCorrectnessChecks(claim), evidence: fresh };
    });

    const current = trimmed ? { ...pack, proofReport: summarizeProof(claims) } : pack;
    const trimmedPart = trimmed ? "dropped stale evidence from " + plural(trimmed, "claim") : "";
    if (!targets.length) return { pack: current, summary: "Sources: " + (trimmedPart || "nothing to strip") + "." };
    const label = "Sources: " + (trimmedPart ? trimmedPart + "; " : "") + targets.length + " sent to strip (only stale or secondary evidence)";
    return resolve(current, targets, "remove", label);
  }

  return {
    async repair(pack, out) {
      expectDecision(out, "REPAIR");
      // A regenerated campaign replaces the old claims; the next check measures it afresh.
      if (out.failAgent) {
        return { pack: await deps.regenerate(pack), summary: "Agent: ran the evidence agent again and regenerated the campaign with its plan." };
      }
      let current = pack;
      const steps: string[] = [];
      if (out.failSources) {
        const result = await repairSources(current);
        current = result.pack;
        steps.push(result.summary);
      }
      if (out.failClaims) {
        const result = await fixClaims(current, "prefer-replace");
        current = result.pack;
        steps.push(result.summary);
      }
      return { pack: current, summary: steps.join(" ") || "Nothing to repair." };
    },

    async strip(pack, out) {
      expectDecision(out, "STRIP");
      let current = pack;
      const steps: string[] = [];
      if (out.failSources) {
        const result = await stripSources(current);
        current = result.pack;
        steps.push(result.summary);
      }
      if (out.failClaims) {
        const result = await fixClaims(current, "remove");
        current = result.pack;
        steps.push(result.summary);
      }
      // There is nothing to take out for a missing agent plan; the next check fails and holds.
      if (out.failAgent) steps.push("Agent: nothing to strip.");
      return { pack: current, summary: steps.join(" ") || "Nothing to strip." };
    }
  };
}
