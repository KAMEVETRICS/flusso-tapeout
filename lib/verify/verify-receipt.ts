// The public recheck of a receipt (spec §6.5, §6.9), run by Flusso's server so it needs no wallet or
// RPC in the reader's browser: the page is the file recorded on X Layer, its keeper is Flusso's, the
// circuit is the one its limits build, every check is on chain and replays to the same decisions, the
// last check's inputs match the claims shown, and, on request, each source still says what is quoted.
import { createHash } from "node:crypto";
import { isAddressEqual, type Address, type Hex } from "viem";
import type { Generator } from "../agent/reasoning-agent";
import { decodeOutputs, N_OUT, type Decision } from "../circuit/encoding";
import { fromHex, packBits, toHex, unpackBits } from "../circuit/netlist";
import { buildRuleNetlist } from "../circuit/rule";
import { campaignIdToBytes16 } from "../chain/ids";
import { HttpError } from "../http";
import { claimNumbersMatch } from "../loop/number-check";
import { secondOpinions } from "../loop/second-model";
import type { ReceiptModel } from "../receipt/model";
import type { Claim, SourceDocument } from "../schemas";
import { excerptAppearsIn } from "../text-match";

export type VerifyChain = {
  fileSha256(path: string, keeper: Address): Promise<Hex>;
  step(processor: Address, rule: bigint, input: Hex, state: Hex): Promise<{ output: Hex; state: Hex }>;
  netlist(processor: Address, rule: bigint): Promise<Hex>;
  // The Checked events in the receipt's transactions (the public RPC caps log queries at 100 blocks),
  // with who sent each transaction.
  checkedEvents(keeper: Address, campaignId: string, txHashes: string[]): Promise<Array<{ attempt: number; rule: bigint; data: Hex; output: Hex; txHash: string; sender: Address }>>;
  keeperInfo(keeper: Address): Promise<{ processor: Address; operator: Address }>;
  // The keeper's Receipt event for the campaign (finishReceipt), found in sealTx when Flusso recorded it,
  // else in the blocks after afterTx (the last check); null when none is found.
  receiptSeal(keeper: Address, campaignId: string, hints: { sealTx: string | null; afterTx: string | null }): Promise<ReceiptSeal | null>;
};
export type ReceiptSeal = { files: string[]; sha256s: Hex[]; sender: Address; txHash: string };
export type VerifyDeps = {
  fetch: typeof fetch;
  chain: VerifyChain;
  generate?: Generator;
  recheckSources: boolean;
  // Flusso's processor and operator; null when they are not configured here.
  flusso: { processor: Address; operator: Address } | null;
  // The seal transaction Flusso recorded for a campaign, if any.
  sealTxOf?: (campaignId: string) => Promise<string | null>;
};
export type SourceCheck = { url: string; claim: string; quoteFound: boolean; numbersMatch: boolean; secondModelAgrees: boolean | null; skipped?: string };
export type VerifyReport = {
  url: string;
  campaignId: string | null;
  issuedByFlusso: boolean | null;
  fileIntact: boolean;
  checksReplayed: boolean;
  ruleMatchesLimits: boolean;
  finalInputsMatchClaims: boolean;
  sources: SourceCheck[];
  problems: string[];
};

const FETCH_TIMEOUT_MS = 20_000;
const MAX_PAGE_BYTES = 5_000_000;
const RECEIPT_PATH = /^\/(c\/[0-9a-f]{32}\/[A-Za-z0-9._-]+)$/;

// Receipts live on TapeKit sites: https://<circuit>-2-<processor>.tapekit.org/c/<campaign>/<file>.
export function receiptPath(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new HttpError(400, "Give the receipt's full address on its TapeKit site.");
  }
  const path = RECEIPT_PATH.exec(parsed.pathname)?.[1];
  if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".tapekit.org") || parsed.port || !path) {
    throw new HttpError(400, "That is not a Flusso receipt address on a TapeKit site (https://…tapekit.org/c/<campaign>/index.html).");
  }
  return path;
}

// Sources are fetched by Flusso's server, so only public web addresses are allowed.
const PRIVATE_HOST = /^(localhost|.+\.localhost|.+\.local|.+\.internal|metadata\.google\.internal)$/i;
export function publicWebAddress(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "not a web address";
  }
  const ipLiteral = /^\d{1,3}(\.\d{1,3}){3}$/.test(parsed.hostname) || parsed.hostname.startsWith("[");
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.port || ipLiteral || PRIVATE_HOST.test(parsed.hostname) || !parsed.hostname.includes(".")) {
    return "not a public web address";
  }
  return null;
}

function decisionOf(output: Hex): Decision | null {
  try {
    return decodeOutputs(unpackBits(fromHex(output), N_OUT)).decision;
  } catch {
    return null;
  }
}

function receiptModel(html: string): ReceiptModel | null {
  const json = /<script type="application\/json" id="receipt-data">([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!json) return null;
  try {
    return JSON.parse(json) as ReceiptModel;
  } catch {
    return null;
  }
}

// Readable text from a page: scripts, styles and tags out; common entities decoded.
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

const MAX_REDIRECTS = 5;

// Redirects are followed by hand so every hop passes publicWebAddress: a public page must not lead the
// server to a private address (cloud metadata, localhost) whose text would then be shown.
async function fetchText(fetchImpl: typeof fetch, url: string): Promise<{ text: string } | { error: string }> {
  let current = url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const refused = publicWebAddress(current);
      if (refused) return { error: `redirected to ${current}, ${refused}` };
      const response = await fetchImpl(current, { redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) return { error: "answered HTTP " + response.status + " with no new address" };
        current = new URL(location, current).toString();
        continue;
      }
      if (!response.ok) return { error: "answered HTTP " + response.status };
      const body = await response.text();
      return { text: body.length > MAX_PAGE_BYTES ? body.slice(0, MAX_PAGE_BYTES) : body };
    }
    return { error: `redirected more than ${MAX_REDIRECTS} times` };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

async function recheckSources(model: ReceiptModel, deps: VerifyDeps, problems: string[]): Promise<SourceCheck[]> {
  const pages = new Map<string, Promise<{ text: string } | { error: string }>>();
  const checks: SourceCheck[] = [];
  const documents: SourceDocument[] = [];
  const toAsk: Claim[] = [];
  for (const [index, claim] of model.claims.entries()) {
    if (!claim.sourceUrl || !claim.quote) continue;
    const base = { url: claim.sourceUrl, claim: claim.text, quoteFound: false, numbersMatch: claimNumbersMatch(claim.text, claim.quote), secondModelAgrees: null as boolean | null };
    const refused = publicWebAddress(claim.sourceUrl);
    if (refused) {
      checks.push({ ...base, skipped: refused });
      problems.push(`The source ${claim.sourceUrl} was not fetched: ${refused}.`);
      continue;
    }
    if (!pages.has(claim.sourceUrl)) pages.set(claim.sourceUrl, fetchText(deps.fetch, claim.sourceUrl));
    const page = await pages.get(claim.sourceUrl)!;
    if ("error" in page) {
      checks.push({ ...base, skipped: "the page " + page.error });
      problems.push(`The source ${claim.sourceUrl} could not be read (${page.error}); its archived snapshot may still show the quote.`);
      continue;
    }
    const text = htmlToText(page.text);
    const quoteFound = excerptAppearsIn(claim.quote, text);
    if (!quoteFound) problems.push(`The quote for "${claim.text.slice(0, 80)}" no longer appears at ${claim.sourceUrl}.`);
    if (!base.numbersMatch) problems.push(`"${claim.text.slice(0, 80)}" states a number its quote does not.`);
    checks.push({ ...base, quoteFound });
    if (deps.generate) {
      const sourceId = "src-" + index;
      documents.push({ id: sourceId, title: claim.sourceTitle || claim.sourceUrl, url: claim.sourceUrl, sourceType: "website", extractedText: text, fetchedAt: new Date().toISOString(), fetchStatus: "fetched", wordCount: text.split(/\s+/).length, completeness: "full", authority: "unknown", contentHash: "" } as SourceDocument);
      toAsk.push({ id: "claim-" + index, text: claim.text, evidence: [{ sourceId, sectionId: "", quote: claim.quote, locator: "", stance: "supports" }] } as unknown as Claim);
    }
  }
  if (deps.generate && toAsk.length) {
    const opinions = await secondOpinions(toAsk, documents, deps.generate);
    let next = 0;
    for (const check of checks) {
      if (check.skipped) continue;
      const opinion = opinions[next++];
      check.secondModelAgrees = opinion?.agrees ?? null;
      if (opinion && !opinion.agrees) problems.push(`A second model does not agree that ${check.url} supports "${check.claim.slice(0, 80)}": ${opinion.reason}`);
    }
  }
  return checks;
}

export async function verifyReceipt(url: string, deps: VerifyDeps): Promise<VerifyReport> {
  const path = receiptPath(url);
  const problems: string[] = [];
  const report: VerifyReport = { url, campaignId: null, issuedByFlusso: null, fileIntact: false, checksReplayed: false, ruleMatchesLimits: false, finalInputsMatchClaims: false, sources: [], problems };

  // A receipt is served from its TapeKit address; a redirect away from it is refused, not followed.
  const page = await deps.fetch(url, { redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }).catch((error: unknown) => error as Error);
  if (page instanceof Error || !page.ok) {
    problems.push("The receipt page could not be read: " + (page instanceof Error ? page.message : "HTTP " + page.status) + ".");
    return report;
  }
  const bytes = new Uint8Array(await page.arrayBuffer());
  const model = receiptModel(new TextDecoder().decode(bytes));
  if (!model) {
    problems.push("This page carries no Flusso receipt data.");
    return report;
  }
  report.campaignId = model.campaignId;
  const { keeper, processor } = model.chain;

  // The page must sit under its own campaign's directory: c/<campaign id as 32 hex digits>/.
  const [, pathHex, fileName] = path.split("/");
  const ownPath = pathHex === campaignIdToBytes16(model.campaignId).slice(2).toLowerCase();
  if (!ownPath) problems.push("This page sits under another campaign's address, not campaign " + model.campaignId + ".");

  // A publisher may write files under c/<id>/ itself (spec 6.7) and, after withdrawing its circuit,
  // rewrite them in the registry. What Flusso vouches for is the file its operator sealed: the
  // keeper's Receipt event lists each file with its SHA-256.
  const pageSha = "0x" + createHash("sha256").update(bytes).digest("hex");
  const recorded = await deps.chain.fileSha256(path, keeper);
  const seal = await deps.chain.receiptSeal(keeper, model.campaignId, {
    sealTx: (await deps.sealTxOf?.(model.campaignId)) ?? null,
    afterTx: model.checks.at(-1)?.txHash ?? null
  });
  const sealIndex = seal ? seal.files.indexOf(fileName) : -1;
  const sealedSha = sealIndex >= 0 ? seal!.sha256s[sealIndex]?.toLowerCase() : undefined;
  report.fileIntact = ownPath && recorded.toLowerCase() === pageSha && sealedSha === pageSha;
  if (recorded.toLowerCase() !== pageSha) problems.push("The page at this address is not the file recorded on X Layer: it was changed after publishing.");
  if (!seal) problems.push("The keeper has no Receipt seal for this campaign.");
  else if (sealIndex < 0) problems.push("The keeper's Receipt seal does not list " + fileName + ".");
  else if (sealedSha !== pageSha) problems.push("The page is not the file Flusso sealed for this campaign: it was rewritten after sealing.");

  const events = await deps.chain.checkedEvents(keeper, model.campaignId, model.checks.map((check) => check.txHash));

  if (deps.flusso) {
    // Anyone can deploy a keeper on Flusso's processor that names Flusso's operator, and check and
    // publish as its authority. Only Flusso can send from its operator, and it checks only keepers it
    // onboarded, so a Flusso receipt is one whose every check Flusso's operator sent.
    const flusso = deps.flusso;
    const info = await deps.chain.keeperInfo(keeper);
    const onFlussoProcessor = isAddressEqual(info.processor, flusso.processor) && isAddressEqual(processor, flusso.processor);
    const sentByFlusso = model.checks.length > 0 && model.checks.every((check) => {
      const event = events.find((item) => item.attempt === check.attempt);
      return event !== undefined && isAddressEqual(event.sender, flusso.operator);
    });
    const sealedByFlusso = seal !== null && isAddressEqual(seal.sender, flusso.operator);
    report.issuedByFlusso = onFlussoProcessor && sentByFlusso && sealedByFlusso && report.fileIntact;
    if (!onFlussoProcessor) problems.push("This receipt's keeper is not on Flusso's processor.");
    if (!sentByFlusso) problems.push("This receipt's checks were not sent by Flusso's operator.");
    if (seal && !sealedByFlusso) problems.push("This receipt was not sealed by Flusso's operator.");
  }

  const rule = BigInt(model.chain.ruleCircuitId);
  for (const event of events) {
    if (event.rule !== rule) problems.push(`Check ${event.attempt} ran circuit #${event.rule}, not the receipt's circuit #${rule}.`);
  }
  report.ruleMatchesLimits = (await deps.chain.netlist(processor, rule)).toLowerCase() === toHex(buildRuleNetlist(model.limits).netlist).toLowerCase();
  if (!report.ruleMatchesLimits) problems.push(`Circuit #${rule} on X Layer is not the circuit the stated limits build.`);

  let replayed = model.checks.length > 0;
  let state: Hex = "0x00";
  for (const check of model.checks) {
    const input = toHex(packBits(check.inputBits));
    const event = events.find((item) => item.attempt === check.attempt);
    if (!event || event.rule !== rule || event.data.toLowerCase() !== input || decisionOf(event.output) !== check.decision) {
      replayed = false;
      problems.push(`Check ${check.attempt} does not match the event recorded on X Layer.`);
    }
    const stepped = await deps.chain.step(processor, rule, input, state);
    if (decisionOf(stepped.output) !== check.decision) {
      replayed = false;
      problems.push(`Replaying check ${check.attempt} through step() gives ${decisionOf(stepped.output)}, not ${check.decision}.`);
      break;
    }
    state = stepped.state;
  }
  const last = model.checks.at(-1);
  if (last?.decision !== "PUBLISH") {
    replayed = false;
    problems.push("The last check is not a PUBLISH.");
  }
  report.checksReplayed = replayed;

  if (last) {
    const shown = (status: string) => Math.min(3, model.claims.filter((claim) => claim.status === status).length);
    const measured = [0, 2, 4].map((k) => last.inputBits[k] + 2 * last.inputBits[k + 1]);
    report.finalInputsMatchClaims = [shown("unsupported"), shown("conflict"), shown("time-sensitive")].join() === measured.join();
    if (!report.finalInputsMatchClaims) problems.push("The last check's claim counts do not match the claims shown on the receipt.");
  }

  if (deps.recheckSources) report.sources = await recheckSources(model, deps, problems);
  return report;
}
