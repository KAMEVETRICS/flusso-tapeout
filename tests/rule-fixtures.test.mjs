import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { forkFixtures } from "../lib/circuit/fork-cases.ts";

// chain/test/rules-equivalence.fork.test.js replays these cases through TapeOut's real step() on a fork.
// They must be what today's rule builder and simulator give, or the fork test proves nothing.
test("the fork fixtures match today's rule builder and simulator", () => {
  const { rules, cases } = forkFixtures();
  const read = (name) => JSON.parse(readFileSync(new URL("../chain/test/fixtures/" + name, import.meta.url), "utf8"));
  assert.deepEqual(read("rules.json"), rules, "run scripts/export-rule-fixtures.ts");
  assert.deepEqual(read("rule-cases.json"), cases, "run scripts/export-rule-fixtures.ts");
  assert.deepEqual(Object.keys(cases).sort(), ["anyAll", "balanced", "mixed", "strict"], "constant-folded rules are among them");
  for (const [name, list] of Object.entries(cases)) assert.ok(list.length >= 16 && list.every((steps) => steps.length === 4), name);
});
