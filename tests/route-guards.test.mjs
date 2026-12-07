import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";

const API = fileURLToPath(new URL("../app/api/", import.meta.url));

// Every API route the public host serves, and what stands in front of it. A new route fails this
// test until it is listed here with its guard; a public route says why it may be public.
const GUARDED_BY = {
  "auth/logout": "public: ends the caller's own session",
  "auth/me": "public: tells the caller who they are",
  "auth/nonce": "public: starts a wallet sign-in",
  "auth/verify": "public: finishes a wallet sign-in",
  "campaigns": "studio",
  "campaigns/[id]": "campaign",
  "campaigns/[id]/exports/[format]": "campaign",
  "campaigns/[id]/pay": "workspace",
  "campaigns/[id]/performance": "campaign",
  "campaigns/[id]/repair-claims": "campaign",
  "campaigns/[id]/sections": "campaign",
  "campaigns/[id]/status": "workspace",
  "campaigns/[id]/visuals/[visualId]": "campaign",
  "campaigns/quote": "workspace",
  "documents": "studio",
  "generate": "studio",
  "health": "public: readiness flags only, no secrets and no spending",
  "invites/[token]": "handler",
  "publishers/[id]": "publisher",
  "publishers/[id]/rule": "publisher",
  "publishers/[id]/withdraw": "publisher",
  "rules/from-english": "quota",
  "rules/preview": "public: builds the preview locally, with no model call",
  "verify": "verify",
  "workspaces": "handler",
  "workspaces/[id]/activity": "handler",
  "workspaces/[id]/api-keys": "handler",
  "workspaces/[id]/campaigns": "workspace",
  "workspaces/[id]/invites": "handler",
  "workspaces/[id]/members": "handler",
  "workspaces/[id]/publishers": "workspace"
};

// What each guard looks like in a route file. A per-method guard must appear once for every HTTP
// method the route exports; handler routes delegate to lib/accounts/handlers.ts, tested on its own.
const MARKERS = {
  studio: { patterns: [/const refused = await studioGate\(request\);\s*if \(refused\) return refused;/g], perMethod: true },
  campaign: { patterns: [/await requireCampaignAccess\(request, id, "(read|change)"\)/g], perMethod: true },
  workspace: { patterns: [/requireAccess\(/g], perMethod: true },
  publisher: { patterns: [/requirePublisherAccess\(/g], perMethod: true },
  quota: { patterns: [/requireWallet\(/g, /takeQuota\(/g], perMethod: true },
  verify: { patterns: [/takeQuota\("verify-sources"/g], perMethod: false },
  handler: { patterns: [/from "@\/lib\/accounts\/handlers"/g], perMethod: false }
};

function routeFiles(directory, prefix = "") {
  const found = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...routeFiles(path.join(directory, entry.name), prefix ? prefix + "/" + entry.name : entry.name));
    else if (entry.name === "route.ts") found.push(prefix);
  }
  return found;
}

test("every API route is listed with its guard", () => {
  assert.deepEqual(routeFiles(API).sort(), Object.keys(GUARDED_BY).sort());
});

test("each guarded route applies its guard in every method it exports", () => {
  for (const [route, guard] of Object.entries(GUARDED_BY)) {
    if (guard.startsWith("public")) continue;
    const marker = MARKERS[guard];
    assert.ok(marker, route + ": unknown guard " + guard);
    const source = readFileSync(path.join(API, route, "route.ts"), "utf8");
    const methods = (source.match(/export (async function|const) (GET|POST|PUT|PATCH|DELETE)\b/g) ?? []).length;
    assert.ok(methods > 0, route + " exports no HTTP method");
    for (const pattern of marker.patterns) {
      const uses = (source.match(pattern) ?? []).length;
      assert.ok(marker.perMethod ? uses >= methods : uses >= 1, `${route}: ${pattern} found ${uses} times for ${methods} methods`);
    }
  }
});

// Outside the studio (off in production), an unexpected error is logged and answered with a
// generic message: database or provider details never reach the client.
test("routes outside the studio never send an internal error message", () => {
  for (const [route, guard] of Object.entries(GUARDED_BY)) {
    if (guard === "studio") continue;
    const source = readFileSync(path.join(API, route, "route.ts"), "utf8");
    assert.doesNotMatch(source, /error instanceof Error \? error\.message|String\(error\)/, route);
  }
});

// readJson stops at its size limit; request.json() reads whatever arrives.
test("routes outside the studio read JSON bodies only through readJson", () => {
  const sources = Object.entries(GUARDED_BY).filter(([, guard]) => guard !== "studio").map(([route]) => [route, readFileSync(path.join(API, route, "route.ts"), "utf8")]);
  sources.push(["lib/accounts/handlers.ts", readFileSync(fileURLToPath(new URL("../lib/accounts/handlers.ts", import.meta.url)), "utf8")]);
  for (const [name, source] of sources) assert.doesNotMatch(source, /request\.json\(\)/, name);
});
