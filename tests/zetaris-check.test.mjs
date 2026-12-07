import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { USL_TABLES, uslTableName } from "../lib/agent/zetaris-catalog.ts";
import { checkZetarisTables } from "../lib/agent/zetaris-check.ts";

const TABLES = USL_TABLES.map(({ table }) => uslTableName(table));
const EMPTY = { rows: [], total: 0 };

test("it reads at most one row from each table the agent uses, and changes nothing", async () => {
  const sent = [];
  const results = await checkZetarisTables(async (sql, options) => {
    sent.push(sql);
    assert.equal(options.limit, 1);
    return EMPTY;
  });
  assert.ok(TABLES.length >= 4, "the catalog's tables were found");
  assert.deepEqual(sent, TABLES.map((table) => "SELECT 1 FROM " + table + " LIMIT 1"));
  assert.deepEqual(results, TABLES.map((table) => ({ table, error: null })), "an empty table is fine on a new deployment");
});

test("it reports each table that can't be read, and still checks the rest", async () => {
  const results = await checkZetarisTables(async (sql) => {
    if (sql.includes(TABLES[1])) throw new Error("Table or view not found");
    return EMPTY;
  });
  assert.deepEqual(results.map((result) => result.error), TABLES.map((_, index) => (index === 1 ? "Table or view not found" : null)));
});

// zetaris:explore rewrites docs/zetaris/exploration.md. On the server that counts as a local change,
// so the next update would stop.
test("the smoke test uses this read-only check, not zetaris:explore", () => {
  const smoke = readFileSync(new URL("../deploy/smoke-test.sh", import.meta.url), "utf8");
  const commands = smoke.split(/\r?\n/).filter((line) => !line.trim().startsWith("#")).join("\n");
  assert.match(commands, /scripts\/check-zetaris\.ts/);
  assert.doesNotMatch(commands, /zetaris:explore|zetaris:setup/);
});
