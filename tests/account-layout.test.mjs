import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";

const rulesIn = (name) => [...readFileSync(new URL("../app/" + name, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector, body]) => ({ selector: selector.trim(), body }));

// The account pages' top bar holds the only links between pages, the workspace switcher and sign-out.
// No screen width may hide them, or someone on a phone can't move around or sign out.
test("no screen width hides the account pages' links, workspace switcher or sign-out", () => {
  const account = rulesIn("account.css");
  const parts = account.filter(({ selector }) => /\.account-links(?! a)|\.nav-right|\.account-menu|\.workspace-switcher|\.sign-in/.test(selector));
  assert.ok(parts.length >= 2, "the top bar's styles were found");
  for (const { selector, body } of parts) assert.doesNotMatch(body, /display:\s*none/, selector);

  // The studio hides its own .nav-right on smaller screens. This selector outranks that rule.
  assert.ok(rulesIn("globals.css").some(({ selector, body }) => selector === ".nav-right" && /display:\s*none/.test(body)), "the studio still hides it");
  assert.match(account.find(({ selector }) => selector === ".account-page .nav-right")?.body ?? "", /display:\s*flex/);
});
