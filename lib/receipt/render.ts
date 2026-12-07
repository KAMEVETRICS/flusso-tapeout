// The receipt page (spec §6.9): one self-contained HTML file per campaign, plus the publisher's index.
// Everything is inline (no external scripts, styles, fonts or images), and the model travels with the
// page as JSON so the "Check it yourself" script can verify it.
import type { Max, RuleLimits } from "../circuit/rule";
import type { ReceiptClaim, ReceiptModel, ReceiptPublisher } from "./model";
import { verifierScript } from "./verifier-script";
import { DECISION_LABELS, measurementWords } from "./words";

// Text nodes need only &, < and >; attributes also need quotes.
const text = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = (value: string) => text(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const safeUrl = (value: string | null) => (value && /^https?:\/\//i.test(value) ? value : null);
const link = (url: string | null, label: string) => {
  const href = safeUrl(url);
  return href ? `<a href="${attr(href)}" rel="noopener noreferrer">${text(label)}</a>` : text(label);
};
// JSON inside a script element: nothing in it may close the element or start markup.
const scriptJson = (value: unknown) =>
  JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
const plural = (count: number, one: string, many = one + "s") => count + " " + (count === 1 ? one : many);
const day = (iso: string) => iso.slice(0, 16).replace("T", " ") + " UTC";

export function receiptStatement(ruleCircuitId: string) {
  return "This receipt shows that the publisher's rule (circuit #" + ruleCircuitId + " on X Layer) was applied to the measurements below at every check, and that the campaign passed it. It does not prove every claim is true: if a source is wrong, a claim that quotes it is wrong too. Opinions and framing are labelled editorial and are not fact-checked. The publisher's name, website and X handle are self-declared and were not verified.";
}

const STYLE = `
:root{--bg:#f7f7f4;--card:#ffffff;--ink:#1c1d1f;--muted:#5d6067;--line:#e3e3de;--accent:#1f6f5c;--warn:#9a5b00;--bad:#a23b3b;--code:#f0f0ec}
@media (prefers-color-scheme:dark){:root{--bg:#121315;--card:#1b1c1f;--ink:#ececea;--muted:#a4a7ad;--line:#2c2e33;--accent:#5fc3a6;--warn:#e0a54a;--bad:#e07a7a;--code:#24262b}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:760px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:1.55rem;line-height:1.25;margin:0 0 4px}
h2{font-size:1.1rem;margin:32px 0 10px}
p{margin:8px 0}
a{color:var(--accent)}
.muted{color:var(--muted)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:10px 0}
.statement{border-left:4px solid var(--accent)}
.notice{border-left:4px solid var(--warn)}
.tag{display:inline-block;font-size:.78rem;padding:1px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted);margin-left:6px;vertical-align:1px}
.tag.ok{color:var(--accent);border-color:var(--accent)}
.tag.bad{color:var(--bad);border-color:var(--bad)}
blockquote{margin:8px 0;padding:6px 12px;border-left:3px solid var(--line);color:var(--muted)}
code,.mono{font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--code);border-radius:4px;padding:1px 4px;overflow-wrap:anywhere;word-break:break-all}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;margin:6px 0}
dt{color:var(--muted)}
dd{margin:0;overflow-wrap:anywhere}
ul,ol{padding-left:20px}
li{margin:4px 0}
button{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:var(--card);cursor:pointer}
button:disabled{opacity:.6;cursor:wait}
textarea{width:100%;font:13px/1.5 ui-monospace,Menlo,Consolas,monospace;background:var(--card);color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:8px}
#hash-output{white-space:pre-wrap}
footer{margin-top:40px;color:var(--muted);font-size:.85rem}
`;

const STATUS_LABELS: Record<string, string> = { supported: "Supported", "time-sensitive": "Time-sensitive", unsupported: "Unsupported", conflict: "Conflicting evidence" };

function limitLine(max: Max, one: string, many: string) {
  if (max === "any") return "Any number of " + many;
  return max === 0 ? "No " + many : "At most " + plural(max, one, many);
}

function limitsList(limits: RuleLimits) {
  return [
    limitLine(limits.maxUnsupported, "unsupported claim", "unsupported claims"),
    limitLine(limits.maxConflicts, "claim with conflicting evidence", "claims with conflicting evidence"),
    limitLine(limits.maxTimeSensitive, "time-sensitive claim", "time-sensitive claims"),
    limits.requirePrimary ? "Every claim needs a primary source" : "Claims may rest on secondary sources",
    limits.allowStale ? "Stale sources are accepted" : "Stale sources are not accepted",
    limits.requireAgent ? "The evidence agent's plan is required" : "The evidence agent's plan is not required"
  ];
}

function claimCard(claim: ReceiptClaim) {
  const agrees = claim.secondModelAgrees === null
    ? `<span class="tag">No second opinion</span>`
    : claim.secondModelAgrees ? `<span class="tag ok">Second model agrees</span>` : `<span class="tag bad">Second model does not agree</span>`;
  const status = STATUS_LABELS[claim.status] ?? claim.status;
  const source = claim.sourceTitle || claim.sourceUrl
    ? `<p class="muted">Source: ${link(claim.sourceUrl, claim.sourceTitle || claim.sourceUrl)}${claim.sourceUrl && claim.sourceTitle ? ` <span class="mono">${text(claim.sourceUrl)}</span>` : ""}</p>`
    : `<p class="muted">No source is cited.</p>`;
  const snapshot = claim.quote
    ? `<p class="muted">Archived copy: ${claim.snapshotUrl && safeUrl(claim.snapshotUrl) ? link(claim.snapshotUrl, "Internet Archive snapshot") : "the snapshot is missing"}</p>`
    : "";
  return `<div class="card">
<p><strong>${text(claim.text)}</strong> <span class="tag${claim.status === "supported" ? " ok" : ""}">${text(status)}</span>${agrees}</p>
${claim.quote ? `<blockquote>${text(claim.quote)}</blockquote>` : ""}
${source}
${snapshot}
${claim.sectionHash ? `<p class="muted">Section hash: <span class="mono">${text(claim.sectionHash)}</span></p>` : ""}
</div>`;
}

function changesParagraph(changed: ReceiptModel["changed"]) {
  const removed = Object.values(changed.removedByReason).reduce((sum, count) => sum + count, 0);
  const reasons = Object.entries(changed.removedByReason).map(([reason, count]) => count + " " + reason).join(", ");
  const claimsWere = (count: number) => count + (count === 1 ? " claim was" : " claims were");
  const parts = [
    changed.replaced ? claimsWere(changed.replaced) + " rewritten with supported wording." : "",
    removed ? claimsWere(removed) + " removed (" + reasons + "). Removed claims are counted, not quoted, because they were never published." : ""
  ].filter(Boolean);
  return parts.length ? `<p>${text(parts.join(" "))}</p>` : `<p class="muted">No claims were rewritten or removed.</p>`;
}

export function renderReceiptHtml(model: ReceiptModel): string {
  const { publisher, chain } = model;
  const title = model.subject + " campaign receipt";
  const claims = model.claims.length ? model.claims.map(claimCard).join("\n") : `<p class="card">No factual claims. Opinions and framing are labelled editorial and are not fact-checked.</p>`;
  const decisions = model.decisions.length
    ? `<ul>${model.decisions.map((decision) => `<li>${text(decision.statement)}${decision.evidence.length ? ` <span class="muted">Evidence: ${decision.evidence.map((id) => `<span class="mono">${text(id)}</span>`).join(" ")}</span>` : ""}</li>`).join("")}</ul>`
    : `<p class="muted">The evidence agent made no accepted decisions for this campaign.</p>`;
  const checks = model.checks.map((check) => `<div class="card">
<p><strong>Check ${check.attempt}</strong> <span class="tag${check.decision === "PUBLISH" ? " ok" : ""}">${check.decision}</span></p>
<p>${text(DECISION_LABELS[check.decision])}</p>
<p class="muted">Inputs: ${text(measurementWords(check.measurements))}.</p>
<p class="muted">Input bits 0 to 8: <span class="mono">${check.inputBits.join("")}</span></p>
<p class="muted">Transaction: <span class="mono">${text(check.txHash)}</span></p>
</div>`).join("\n");
  const deliverables = model.deliverables.length
    ? model.deliverables.map((d) => `<div class="card"><p><strong>${text(d.id)}</strong> <span class="tag">${text(d.platform)}</span></p><p class="muted">SHA-256: <span class="mono">${d.full}</span></p><p class="muted">Text only, links removed: <span class="mono">${d.textOnly}</span></p></div>`).join("\n")
    : `<p class="muted">No deliverables.</p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${text(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<p class="muted">Flusso campaign receipt</p>
<h1>${text(model.subject)}</h1>
<p class="muted">Published ${text(day(model.dates.published))} by ${text(publisher.name)}</p>
</header>

<div class="card statement"><p>${text(receiptStatement(chain.ruleCircuitId))}</p></div>
${model.subjectIsPublisher ? "" : `<div class="card notice"><p>${text("About " + model.subject + ". " + model.subject + " did not publish this campaign.")}</p></div>`}

<h2>Publisher</h2>
<div class="card">
<dl>
<dt>Name</dt><dd>${text(publisher.name)} <span class="tag">self-declared</span></dd>
<dt>Kind</dt><dd>${publisher.kind === "brand" ? "Brand" : "Creator"}</dd>
<dt>Website</dt><dd>${publisher.website ? link(publisher.website, publisher.website) + ` <span class="tag">self-declared</span>` : `<span class="muted">none given</span>`}</dd>
<dt>X handle</dt><dd>${publisher.xHandle ? text(publisher.xHandle) + ` <span class="tag">self-declared</span>` : `<span class="muted">none given</span>`}</dd>
<dt>Wallet</dt><dd><span class="mono">${text(publisher.wallet)}</span></dd>
</dl>
</div>

<h2>Campaign</h2>
<div class="card">
<dl>
<dt>Goal</dt><dd>${text(model.goal)}</dd>
<dt>Created</dt><dd>${text(day(model.dates.created))}</dd>
<dt>Published</dt><dd>${text(day(model.dates.published))}</dd>
<dt>Campaign ID</dt><dd><span class="mono">${text(model.campaignId)}</span></dd>
</dl>
</div>

<h2>Factual claims</h2>
${claims}

<h2>What changed</h2>
${changesParagraph(model.changed)}

<h2>Evidence agent decisions</h2>
${decisions}

<h2>The publisher's rule</h2>
<ul>${limitsList(model.limits).map((line) => `<li>${text(line)}</li>`).join("")}</ul>

<h2>Checks</h2>
${checks}

<h2>On chain</h2>
<div class="card">
<dl>
<dt>Rule circuit</dt><dd>#${text(chain.ruleCircuitId)} on X Layer</dd>
<dt>Processor</dt><dd><span class="mono">${text(chain.processor)}</span></dd>
<dt>SiteKeeper</dt><dd><span class="mono">${text(chain.keeper)}</span></dd>
<dt>Check inputs</dt><dd>version ${chain.checkInputVersion}</dd>
<dt>RPC</dt><dd><span class="mono">${text(chain.rpcUrl)}</span></dd>
</dl>
</div>

<h2>Deliverables</h2>
<p class="muted">The posts themselves belong to the publisher and are not published here, only their hashes. A hash covers the final copy as Flusso delivered it, in Unicode NFC with LF line endings and trailing spaces trimmed.</p>
${deliverables}

<h2>Check it yourself</h2>
<div class="card">
<p>This button asks the public X Layer RPC above for each check's transaction, replays the rule's <code>step()</code> from the zero state, and compares circuit #${text(chain.ruleCircuitId)} on chain with the circuit the stated limits build.</p>
<p><button id="verify-run" type="button">Replay the checks</button></p>
<ol id="verify-output" aria-live="polite"></ol>
<p><label for="hash-input">Paste a post to hash it:</label></p>
<textarea id="hash-input" rows="6" spellcheck="false"></textarea>
<p id="hash-output" class="mono" aria-live="polite"></p>
</div>

<footer>Made with Flusso. Receipt format version ${model.version}.</footer>
</main>
<script type="application/json" id="receipt-data">${scriptJson(model)}</script>
<script>${verifierScript()}</script>
</body>
</html>
`;
}

export function renderIndexHtml(publisher: ReceiptPublisher, entries: { campaignId: string; title: string; publishedAt: string }[]): string {
  const sorted = [...entries].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const list = sorted.length
    ? `<ul>${sorted.map((entry) => `<li><a href="c/${attr(entry.campaignId)}/index.html">${text(entry.title)}</a> <span class="muted">${text(day(entry.publishedAt))}</span></li>`).join("")}</ul>`
    : `<p class="muted">No receipts yet.</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${text(publisher.name)} campaign receipts</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<p class="muted">Flusso campaign receipts</p>
<h1>${text(publisher.name)}</h1>
<p class="muted">Name, website and X handle are self-declared. Wallet <span class="mono">${text(publisher.wallet)}</span></p>
${list}
<footer>Made with Flusso.</footer>
</main>
</body>
</html>
`;
}
