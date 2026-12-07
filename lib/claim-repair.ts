import { assetText } from "./editorial-policy";
import type { ArticleContent, CarouselSlide, Claim, ContentAsset, VideoScript, VisualBrief } from "./schemas";
import { excerptAppearsIn, says, statementKey } from "./text-match";

// One post to repair: its asset, the open claims it carries, and the visual briefs of that asset
// that state one of those claims.
export type RepairUnit = { assetId: string; claimIds: string[]; visualIds: string[] };

export type PostRepair = {
  assetUpdate: {
    title: string;
    copy: string;
    threadPosts: string[];
    article: ArticleContent | null;
    slides: CarouselSlide[];
    videoScript: VideoScript | null;
    linkedClaims: string[];
  };
  visualBriefUpdates: Array<{
    visualBriefId: string;
    purpose: string;
    keyMessage: string;
    dataPoints: string[];
    prompt: string;
    altText: string;
    sourceIds: string[];
  }>;
  claimResolutions: Array<{
    claimId: string;
    action: "removed" | "replaced-with-supported";
    note: string;
    replacementText: string | null;
    sourceId: string | null;
    // An exact passage of the cited source that states the replacement; code checks it is there.
    evidenceQuote: string | null;
    confidence: number | null;
  }>;
};

export type PostRepairOutcome = { unit: RepairUnit; repair: PostRepair } | { unit: RepairUnit; error: string };

// No post could be rewritten: every post's repair failed or was rejected.
export class ClaimRepairError extends Error {
  readonly failures: string[];

  constructor(failures: string[]) {
    super("no post could be repaired (" + failures.slice(0, 3).join("; ") + ")");
    this.name = "ClaimRepairError";
    this.failures = failures;
  }
}

function usedIn(claim: Claim) {
  return new Set(claim.contentUsedIn.split(/[^a-zA-Z0-9-]+/).filter(Boolean));
}

// REPAIR can give two claims the same words: one replacement for two claims, or a replacement that
// says what a supported claim in the posts already says. One claim then stands for the statement: a
// claim replaced now is folded into the supported claim that says it (one not replaced now first,
// then the earliest), and the posts linked to it link that claim instead. A claim still failing is
// never the one that stands: the replacement's quote was verified, its words were not.
export function foldRepeatedReplacements(claims: Claim[], assets: ContentAsset[], replacedNow: ReadonlySet<string>): { claims: Claim[]; assets: ContentAsset[] } {
  const stands = (claim: Claim) => claim.status === "supported" && !(claim.resolutionStatus === "repaired" && claim.repairAction === "removed");
  const owner = new Map<string, string>();
  for (const claim of [...claims.filter((item) => !replacedNow.has(item.id)), ...claims.filter((item) => replacedNow.has(item.id))]) {
    const key = statementKey(claim.text);
    if (stands(claim) && !owner.has(key)) owner.set(key, claim.id);
  }
  const into = new Map<string, string>();
  for (const claim of claims) {
    const id = owner.get(statementKey(claim.text));
    if (replacedNow.has(claim.id) && id && id !== claim.id) into.set(claim.id, id);
  }
  if (!into.size) return { claims, assets };

  const places = new Map<string, Set<string>>();
  for (const claim of claims) {
    const id = into.get(claim.id);
    if (id) places.set(id, new Set([...(places.get(id) ?? []), ...usedIn(claim)]));
  }
  return {
    claims: claims.map((claim) => {
      const id = into.get(claim.id);
      if (id) return { ...claim, resolutionStatus: "repaired" as const, repairAction: "removed" as const, repairNote: "Its replacement says what " + id + " says, so " + id + " stands for it." };
      const more = places.get(claim.id);
      return more ? { ...claim, contentUsedIn: [...new Set([...usedIn(claim), ...more])].join(", ") } : claim;
    }),
    assets: assets.map((asset) => asset.linkedClaims.some((id) => into.has(id))
      ? { ...asset, linkedClaims: [...new Set(asset.linkedClaims.map((id) => into.get(id) ?? id))] }
      : asset)
  };
}

// Links each claim to every post that says it in the same words, so they are all repaired together.
export function linkPostsSaying(claims: Claim[], assets: ContentAsset[]): ContentAsset[] {
  return assets.map((asset) => {
    const text = assetText(asset);
    const ids = claims.filter((claim) => !asset.linkedClaims.includes(claim.id) && says(text, claim.text)).map((claim) => claim.id);
    return ids.length ? { ...asset, linkedClaims: [...asset.linkedClaims, ...ids] } : asset;
  });
}

// The post as its repair leaves it. An empty title or copy keeps the old one.
export function repairedPost(asset: ContentAsset, update: PostRepair["assetUpdate"]): ContentAsset {
  return {
    ...asset,
    title: update.title.trim() || asset.title,
    copy: update.copy.trim() || asset.copy,
    threadPosts: update.threadPosts,
    article: update.article,
    slides: update.slides,
    videoScript: update.videoScript
  };
}

export function buildRepairUnits(targets: Claim[], assets: ContentAsset[], visuals: VisualBrief[]): RepairUnit[] {
  const targetIds = new Set(targets.map((claim) => claim.id));
  return assets.flatMap((asset) => {
    const assetVisualIds = visuals.filter((visual) => visual.assetId === asset.id).map((visual) => visual.id);
    const claimIds = new Set(asset.linkedClaims.filter((claimId) => targetIds.has(claimId)));
    const visualIds = new Set<string>();
    for (const claim of targets) {
      const places = usedIn(claim);
      for (const visualId of assetVisualIds) {
        if (places.has(visualId)) {
          claimIds.add(claim.id);
          visualIds.add(visualId);
        }
      }
    }
    return claimIds.size ? [{ assetId: asset.id, claimIds: Array.from(claimIds), visualIds: Array.from(visualIds) }] : [];
  });
}

type Resolution = PostRepair["claimResolutions"][number];

// For the claims that can only be taken out, every resolution counts as a removal, whatever action
// the model chose; a post that still links the claim is then rejected for keeping it.
export function asRemovals(repair: PostRepair, claimIds: ReadonlySet<string>): PostRepair {
  return {
    ...repair,
    claimResolutions: repair.claimResolutions.map((item) => (claimIds.has(item.claimId)
      ? { ...item, action: "removed" as const, replacementText: null, sourceId: null, evidenceQuote: null, confidence: null }
      : item))
  };
}

// Why one post's repair of one claim is not usable, or null when it is.
function resolutionProblem(
  claim: Claim,
  unit: RepairUnit,
  repair: PostRepair,
  sourceText: Map<string, string>
): string | null {
  const resolution = repair.claimResolutions.find((item) => item.claimId === claim.id);
  if (!resolution) return "returned no resolution for " + claim.id;
  const keeps = repair.assetUpdate.linkedClaims.includes(claim.id);
  const visualsForClaim = unit.visualIds.filter((visualId) => usedIn(claim).has(visualId));
  const updated = new Set(repair.visualBriefUpdates.map((update) => update.visualBriefId));
  if (visualsForClaim.some((visualId) => !updated.has(visualId))) return "did not rewrite every visual stating " + claim.id;
  if (resolution.action === "removed") return keeps ? "kept " + claim.id + " after removing it" : null;
  if (!keeps) return "dropped " + claim.id + " after replacing it";
  if (!resolution.replacementText?.trim() || resolution.confidence === null) return "gave no replacement for " + claim.id;
  if (!resolution.sourceId || !sourceText.has(resolution.sourceId)) return "cited an unknown source for " + claim.id;
  if (!resolution.evidenceQuote || !excerptAppearsIn(resolution.evidenceQuote, sourceText.get(resolution.sourceId) as string)) {
    return "quoted a passage its source does not contain for " + claim.id;
  }
  const visualSourcesOk = repair.visualBriefUpdates
    .filter((update) => visualsForClaim.includes(update.visualBriefId))
    .every((update) => update.sourceIds.includes(resolution.sourceId as string));
  return visualSourcesOk ? null : "did not cite the replacement source in its visuals for " + claim.id;
}

// Combines per-post repairs. A post's rewrite is applied only when it resolves every claim it
// carries; a claim counts as repaired only when every post carrying it resolved it and no post still
// says it. Posts may differ: a claim that one replaces and another drops is replaced.
// sourceText maps each source a replacement may cite to its captured text.
export function combinePostRepairs(
  targets: Claim[],
  outcomes: PostRepairOutcome[],
  sourceText: Map<string, string>,
  assets: ContentAsset[]
): {
  appliedRepairs: Map<string, PostRepair>;
  resolutions: Map<string, Resolution>;
  failures: string[];
} {
  const claimById = new Map(targets.map((claim) => [claim.id, claim]));
  const appliedRepairs = new Map<string, PostRepair>();
  const failures: string[] = [];

  for (const outcome of outcomes) {
    if ("error" in outcome) {
      failures.push(outcome.unit.assetId + ": " + outcome.error);
      continue;
    }
    const problems = outcome.unit.claimIds.flatMap((claimId) => {
      const claim = claimById.get(claimId);
      const problem = claim ? resolutionProblem(claim, outcome.unit, outcome.repair, sourceText) : null;
      return problem ? [problem] : [];
    });
    if (problems.length) failures.push(outcome.unit.assetId + ": " + problems.join("; "));
    else appliedRepairs.set(outcome.unit.assetId, outcome.repair);
  }

  const texts = assets.map((asset) => {
    const repair = appliedRepairs.get(asset.id);
    return { id: asset.id, text: assetText(repair ? repairedPost(asset, repair.assetUpdate) : asset) };
  });
  const resolutions = new Map<string, Resolution>();
  for (const claim of targets) {
    const carriers = outcomes.filter((outcome) => outcome.unit.claimIds.includes(claim.id));
    if (!carriers.length) continue;
    const chosen = carriers.map((outcome) =>
      appliedRepairs.get(outcome.unit.assetId)?.claimResolutions.find((item) => item.claimId === claim.id)
    );
    if (chosen.some((item) => !item)) continue;
    const resolution = (chosen.find((item) => item?.action === "replaced-with-supported") ?? chosen[0]) as Resolution;
    const still = texts.filter((post) => says(post.text, claim.text, resolution.replacementText ?? "")).map((post) => post.id);
    if (still.length) failures.push(claim.id + ": still said in " + still.join(", "));
    else resolutions.set(claim.id, resolution);
  }
  return { appliedRepairs, resolutions, failures };
}
