// The second model (spec §6.5): a model from a different provider than the one that wrote the
// campaign reads each claim against the passages it quotes, re-reads the finished posts for factual
// statements the claim list missed, and looks in them for statements that were taken out.
import { z } from "zod";
import type { Generator } from "../agent/reasoning-agent";
import { assetText } from "../editorial-policy";
import type { Claim, ContentAsset, SourceDocument } from "../schemas";
import { sectionContaining, splitIntoSections } from "../sections";
import type { SourceSection } from "../sections";
import { MIN_STATEMENT_CHARS, normalizeForMatch, statementKey } from "../text-match";
import { CHANGING_DETAIL } from "../time-sensitive";

export type SecondOpinion = { claimId: string; agrees: boolean; timeSensitive: boolean; reason: string; model: string };
export type MissedClaim = { assetId: string; text: string };

const OPINION_BATCH = 10;
const ASSET_BATCH = 6;
const QUOTES_PER_CLAIM = 3;
const OPINION_MAX_TOKENS = 2_000;
const MISSED_MAX_TOKENS = 2_000;

export const OpinionsSchema = z.object({
  opinions: z.array(z.object({ claimId: z.string(), agrees: z.boolean(), timeSensitive: z.boolean(), reason: z.string() }))
});
export const MissedSchema = z.object({
  missed: z.array(z.object({ assetId: z.string(), text: z.string() }))
});

const OPINION_INSTRUCTIONS = [
  "You check marketing claims against the source passages they cite.",
  "For each claim, read its quotes inside their sections and decide whether they fully support the claim exactly as written.",
  "agrees is false when the claim overstates or generalises the passage; changes a number, date, unit, scope or qualifier; credits the wrong party; or says anything the passages do not say.",
  "agrees is true only when a careful reader would find every part of the claim backed by the passages.",
  "reason is one sentence; when you disagree, name the gap.",
  "timeSensitive is a separate question. It is true when the claim gives " + CHANGING_DETAIL + ". It is false when the claim only says how something works or where to find such a detail.",
  "Return exactly one opinion for each claimId you are given, and no others."
].join(" ");

const MISSED_INSTRUCTIONS = [
  "You re-read finished marketing posts for factual statements missing from the claim list.",
  "A factual statement asserts something checkable: a number, price, date, ranking, comparison, superlative, award, certification, partnership, customer, product capability, or a health or environmental effect.",
  "Skip opinions, framing, questions, calls to action and hashtags.",
  "Skip any statement the claim list already covers, even in other words.",
  "For each missed statement, return the assetId and the statement copied word for word from that asset.",
  "Return an empty list when nothing is missing."
].join(" ");

const LEFTOVER_INSTRUCTIONS = [
  "Some statements failed a marketing campaign's checks and were taken out of it. You look in the finished posts for any that are still there.",
  "A post still makes a statement when it says the same thing, in the same or other words, including the same number, date, name or comparison.",
  "A post that only covers the same topic, or says something weaker or different, does not make it.",
  "Skip any statement the claim list covers.",
  "For each one you find, return the assetId and the statement copied word for word from that asset.",
  "Return an empty list when no post still makes any of them."
].join(" ");

function chunk<T>(items: T[], size: number) {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
}

function sectionsCache(sources: SourceDocument[]) {
  const byId = new Map(sources.map((source) => [source.id, source]));
  const cache = new Map<string, SourceSection[]>();
  return (sourceId: string) => {
    const source = byId.get(sourceId);
    if (!source) return { source: undefined, sections: [] as SourceSection[] };
    if (!cache.has(sourceId)) cache.set(sourceId, splitIntoSections(source));
    return { source, sections: cache.get(sourceId)! };
  };
}

// The batch as the model sees it: each cited section once, and each claim with its quotes.
function opinionInput(claims: Claim[], lookup: ReturnType<typeof sectionsCache>) {
  const sections = new Map<string, { id: string; source: string; url: string; text: string }>();
  const items = claims.map((claim) => ({
    claimId: claim.id,
    claim: claim.text,
    evidence: claim.evidence.filter((evidence) => evidence.stance === "supports").slice(0, QUOTES_PER_CLAIM).map((evidence, index) => {
      const { source, sections: sourceSections } = lookup(evidence.sourceId);
      if (!source) return { sectionId: "", quote: evidence.quote };
      // A quote can sit outside every section's text, such as in a heading: then it is its own passage.
      const passage = sectionContaining(sourceSections, evidence.quote) ?? { id: claim.id + "-quote-" + (index + 1), text: evidence.quote };
      if (!sections.has(passage.id)) sections.set(passage.id, { id: passage.id, source: source.title, url: source.url ?? "", text: passage.text });
      return { sectionId: passage.id, quote: evidence.quote };
    })
  }));
  return { sections: [...sections.values()], claims: items };
}

export async function secondOpinions(claims: Claim[], sources: SourceDocument[], generate: Generator): Promise<SecondOpinion[]> {
  const lookup = sectionsCache(sources);
  const ask = async (batch: Claim[]) => {
    const { output, model } = await generate({
      step: "second-opinion",
      schema: OpinionsSchema,
      instructions: OPINION_INSTRUCTIONS,
      input: opinionInput(batch, lookup),
      maxTokens: OPINION_MAX_TOKENS
    });
    const wanted = new Set(batch.map((claim) => claim.id));
    const found = new Map<string, SecondOpinion>();
    for (const opinion of output.opinions) {
      if (wanted.has(opinion.claimId) && !found.has(opinion.claimId)) found.set(opinion.claimId, { ...opinion, model });
    }
    return { found, model };
  };

  const opinions: SecondOpinion[] = [];
  for (const batch of chunk(claims, OPINION_BATCH)) {
    const first = await ask(batch);
    let model = first.model;
    const found = first.found;
    const unanswered = batch.filter((claim) => !found.has(claim.id));
    if (unanswered.length) {
      const retry = await ask(unanswered);
      model = retry.model;
      for (const [id, opinion] of retry.found) found.set(id, opinion);
    }
    // The second model must agree; a claim it still gives no opinion on does not pass.
    for (const claim of batch) {
      opinions.push(found.get(claim.id) ?? { claimId: claim.id, agrees: false, timeSensitive: false, reason: "The second model gave no opinion on this claim.", model });
    }
  }
  return opinions;
}

// Statements the model reports are kept only when they appear in that asset's text, so an invented
// statement can never become a claim that holds the campaign.
async function findStatements(assets: ContentAsset[], claims: Claim[], request: { step: string; instructions: string; takenOut?: string[] }, generate: Generator): Promise<MissedClaim[]> {
  const { step, instructions, takenOut } = request;
  const listed = claims
    .filter((claim) => !(claim.resolutionStatus === "repaired" && claim.repairAction === "removed"))
    .map((claim) => ({ assetId: claim.contentUsedIn, text: claim.text }));
  const missed: MissedClaim[] = [];
  const seen = new Set<string>();
  for (const batch of chunk(assets, ASSET_BATCH)) {
    const texts = new Map(batch.map((asset) => [asset.id, assetText(asset)]));
    const { output } = await generate({
      step,
      schema: MissedSchema,
      instructions,
      input: { ...(takenOut ? { takenOut } : {}), claims: listed, assets: batch.map((asset) => ({ assetId: asset.id, platform: asset.platform, text: texts.get(asset.id) })) },
      maxTokens: MISSED_MAX_TOKENS
    });
    for (const item of output.missed) {
      const text = item.text.trim();
      const assetTextValue = texts.get(item.assetId);
      const key = item.assetId + "\n" + statementKey(text);
      if (!assetTextValue || statementKey(text).length < MIN_STATEMENT_CHARS || seen.has(key)) continue;
      if (!appearsIn(text, assetTextValue)) continue;
      seen.add(key);
      missed.push({ assetId: item.assetId, text });
    }
  }
  return missed;
}

export function findMissedClaims(assets: ContentAsset[], claims: Claim[], generate: Generator): Promise<MissedClaim[]> {
  return findStatements(assets, claims, { step: "missed-claims", instructions: MISSED_INSTRUCTIONS }, generate);
}

export async function findLeftovers(assets: ContentAsset[], claims: Claim[], takenOut: string[], generate: Generator): Promise<MissedClaim[]> {
  if (!takenOut.length) return [];
  return findStatements(assets, claims, { step: "leftovers", instructions: LEFTOVER_INSTRUCTIONS, takenOut }, generate);
}

// Word for word, ignoring case, spacing and the punctuation around the statement.
function appearsIn(statement: string, text: string) {
  const squash = (value: string) => normalizeForMatch(value).replace(/\s/g, "");
  return squash(text).includes(squash(statement.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "")));
}
