import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { PRESETS } from "../lib/circuit/rule.ts";
import { ruleIsSaved, sameLimits, saveLabel, suggestionMessage } from "../lib/client/rule-editor.ts";

const { strict, balanced } = PRESETS;
// The database returns the same limits with their keys in another order.
const stored = Object.fromEntries(Object.entries(strict).reverse());

test("limits are the same whatever order their keys are in", () => {
  assert.notEqual(JSON.stringify(stored), JSON.stringify(strict), "the order does differ");
  assert.equal(sameLimits(strict, stored), true);
  assert.equal(sameLimits(stored, strict), true);
  for (const [key, value] of Object.entries({ maxUnsupported: 2, maxConflicts: "any", maxTimeSensitive: 0, requirePrimary: false, allowStale: true, requireAgent: false })) {
    assert.equal(sameLimits({ ...strict, [key]: value }, stored), false, key);
  }
});

test("a rule is saved once it matches the publisher's, unless a change still needs its signature", () => {
  assert.equal(ruleIsSaved(strict, { limits: stored, pendingRule: null }), true);
  assert.equal(ruleIsSaved(balanced, { limits: stored, pendingRule: null }), false);
  assert.equal(ruleIsSaved(strict, { limits: stored, pendingRule: { circuitId: "7", limits: balanced } }), false);
});

test("the button says Saved when there is nothing to save, and otherwise what it will do", () => {
  assert.equal(saveLabel({ busy: false, saved: true, onChain: false }), "Saved");
  assert.equal(saveLabel({ busy: false, saved: true, onChain: true }), "Saved");
  assert.equal(saveLabel({ busy: false, saved: false, onChain: false }), "Save");
  assert.equal(saveLabel({ busy: false, saved: false, onChain: true }), "Save and sign");
  assert.equal(saveLabel({ busy: true, saved: false, onChain: true }), "Working…");
});

test("a suggestion that matches the saved rule says so, instead of asking to save it", () => {
  assert.equal(suggestionMessage(strict, { limits: stored, pendingRule: null }), "These limits match the rule you already have, so there is nothing to save.");
  assert.equal(suggestionMessage(balanced, { limits: stored, pendingRule: null }), "Suggested limits filled in. Check them, then save.");
});

// A button is also switched off when it has nothing to do, so this cursor must not look like loading.
test("switched-off buttons don't show the loading cursor", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const rules = [...css.matchAll(/([^{}]*:disabled[^{}]*)\{([^{}]*)\}/g)];
  assert.ok(rules.some(([, selector]) => selector.trim() === "button:disabled"), "the rule for every button was found");
  for (const [, selector, body] of rules) assert.doesNotMatch(body, /cursor:\s*(wait|progress)/, selector.trim());
});
