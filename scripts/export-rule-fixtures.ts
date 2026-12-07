// Writes the fork tests' fixtures: chain/test/fixtures/rules.json (each rule's netlist) and
// rule-cases.json (input sequences with the simulator's outputs, for rules-equivalence.fork.test.js).
// tests/rule-fixtures.test.mjs fails when they fall behind lib/circuit.
// Run: node --experimental-strip-types --no-warnings --import ./tests/resolve-ts.mjs scripts/export-rule-fixtures.ts
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { forkFixtures } from "../lib/circuit/fork-cases";

const { rules, cases } = forkFixtures();
const directory = path.join("chain", "test", "fixtures");
mkdirSync(directory, { recursive: true });
writeFileSync(path.join(directory, "rules.json"), JSON.stringify(rules, null, 2) + "\n");
writeFileSync(path.join(directory, "rule-cases.json"), JSON.stringify(cases, null, 2) + "\n");
console.log("wrote", directory, Object.entries(rules).map(([name, rule]) => `${name}: ${rule.nNand} NAND, ${rule.nLatch} LATCH, ${cases[name].length} cases`).join("; "));
