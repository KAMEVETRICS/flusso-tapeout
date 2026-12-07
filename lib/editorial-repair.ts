// Editorial checks after the checking loop rewrites posts. The editorial checks run while a campaign
// is written; a claim repair or strip rewrites posts afterwards, so the posts it rewrote are checked
// again and their hard issues repaired once (lib/loop/actions.ts). The loop's next check then reads
// the repaired words, so nothing is published unchecked.
import { assetBodyText } from "./deliverable-text";
import { inspectEditorialAssets, threadOverlongXPost, type EditorialIssue } from "./editorial-policy";
import type { ContentAsset, DeliveryPack } from "./schemas";

// The model's repair could not be used (a post ID it was not given, or a post it left out). The
// claim fix stands; a provider that could not be reached throws its own error instead.
export class EditorialRepairError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EditorialRepairError";
  }
}

// What the model may change in a post: its words. Its platform, format and place in the campaign stay.
export type PostWords = Pick<ContentAsset, "id" | "title" | "copy" | "cta" | "threadPosts" | "article" | "slides" | "videoScript">;

export const EDITORIAL_REPAIR_RULES = [
  "Return exactly one repaired asset for every supplied rejected asset, reusing its exact id.",
  "Correct every qualityGateFeedback issue for that asset. Keep its platform, contentFormat and CTA intent, and every fact, figure and claim it already makes, in the same words where you can.",
  "Add no new facts, figures, names or claims beyond supportedStatements: develop the post's existing point instead.",
  "A thin-rewrite post lost most of its words when a claim was taken out of it. Rebuild it into a complete post on its point, from its remaining facts and, where they fit, facts from supportedStatements as stated there; never leave only a pointer to a link.",
  "A repaired thread must contain three to twelve nonempty threadPosts of at most 280 characters each.",
  "Explicitly return threadPosts, article, slides, videoScript, editorialMode, contentFormat, and visualBriefId for every repair."
].join("\n");

// A post under this many words, or under half its earlier words, has lost its point.
export const MIN_POST_WORDS = 12;
export const postWordCount = (asset: ContentAsset) => assetBodyText(asset).split(/\s+/).filter(Boolean).length;

// The given posts a rewrite left without their point: shorter than before, and under 12 words or
// under half their earlier words. Taking a time-sensitive fee out once left "Check current
// conditions: <link>".
export function thinRewriteIssues(before: ContentAsset[], after: ContentAsset[], assetIds: Set<string>): EditorialIssue[] {
  const earlier = new Map(before.map((asset) => [asset.id, postWordCount(asset)]));
  return after.flatMap((asset) => {
    const was = earlier.get(asset.id);
    const words = postWordCount(asset);
    if (!assetIds.has(asset.id) || was === undefined || words >= was || (words >= MIN_POST_WORDS && words >= 0.5 * was)) return [];
    return [{
      assetId: asset.id,
      code: "thin-rewrite" as const,
      message: "This post fell from " + was + " to " + words + " words when a claim was taken out. Rebuild it into a complete post on the same point: what it is, how it works and why it matters to the reader."
    }];
  });
}

const postWords = (asset: ContentAsset) =>
  JSON.stringify([asset.title, asset.copy, asset.cta, asset.threadPosts, asset.article, asset.slides, asset.videoScript, asset.contentFormat]);

// The posts whose words differ between two versions of a campaign.
export function rewrittenPostIds(before: ContentAsset[], after: ContentAsset[]): Set<string> {
  const earlier = new Map(before.map((asset) => [asset.id, postWords(asset)]));
  return new Set(after.filter((asset) => earlier.get(asset.id) !== postWords(asset)).map((asset) => asset.id));
}

// The editorial issues in the given posts that the loop repairs: the hard ones, and words the voice
// guide avoids (a rewrite put them there; one repair is cheap). Other style issues, such as a
// sentence repeated across posts, are left, as after the editorial repair while writing.
export function issuesToRepairIn(pack: Pick<DeliveryPack, "assets" | "brief" | "voiceGuide">, assetIds: Set<string>): EditorialIssue[] {
  const avoidTerms = pack.voiceGuide?.avoidTerms.map((item) => item.term) ?? [];
  return inspectEditorialAssets(pack.assets, pack.brief, avoidTerms).filter((issue) => (!issue.soft || issue.code === "voice-avoid-term") && assetIds.has(issue.assetId));
}

// Puts the repaired words into their posts. Every rejected post must come back, and nothing else.
export function mergeEditorialRepairs(assets: ContentAsset[], repairs: PostWords[], rejected: Set<string>): ContentAsset[] {
  const unknown = repairs.find((repair) => !rejected.has(repair.id));
  if (unknown) throw new EditorialRepairError("the editorial repair returned an unknown post ID, " + unknown.id);
  const byId = new Map(repairs.map((repair) => [repair.id, repair]));
  const omitted = [...rejected].find((id) => !byId.has(id));
  if (omitted) throw new EditorialRepairError("the editorial repair omitted " + omitted);
  return assets.map((asset) => {
    const repair = byId.get(asset.id);
    if (!repair) return asset;
    return threadOverlongXPost({
      ...asset,
      title: repair.title.trim() || asset.title,
      copy: repair.copy.trim() || asset.copy,
      cta: repair.cta.trim() || asset.cta,
      threadPosts: repair.threadPosts,
      article: repair.article,
      slides: repair.slides,
      videoScript: repair.videoScript
    });
  });
}
