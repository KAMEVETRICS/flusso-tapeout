// Setting up the tables (ensureSchema in lib/db.ts): a few requests however many statements there
// are, only when the statements changed, and safe when several processes start together. Always
// PGlite, never TEST_DATABASE_URL: each test needs an empty database.
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgliteSql } from "./helpers/test-database.mjs";

// An empty database, and a record of what would be requests to Neon: one for each statement sent on
// its own, one for each transaction.
async function emptyDatabase(t) {
  const db = new PGlite();
  await db.waitReady;
  t.after(() => db.close());
  const real = pgliteSql(db);
  const requests = [];
  const alone = (query) => ({
    ...query,
    then: (resolve, reject) => {
      requests.push([query.text]);
      return query.then(resolve, reject);
    }
  });
  const sql = (strings, ...values) => alone(real(strings, ...values));
  sql.query = (text, values) => alone(real.query(text, values));
  sql.transaction = (queries) => {
    requests.push(queries.map((query) => query.text));
    return real.transaction(queries);
  };
  return { sql, requests };
}

// Each copy of lib/db.ts has its own memory of what is set up, as each process does.
let processes = 0;
async function newProcess(sql) {
  processes += 1;
  const db = await import("../lib/db.ts?process=" + processes);
  db.useDatabaseForTests(sql);
  return db;
}

const tablesIn = async (sql) => (await sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`).map((row) => row.table_name);

test("setting up every table takes four requests, not one for each statement", async (t) => {
  const { sql, requests } = await emptyDatabase(t);
  (await import("../lib/db.ts")).useDatabaseForTests(sql);
  const { ensureAccountSchema } = await import("../lib/accounts/schema.ts");
  await ensureAccountSchema();
  assert.equal(requests.length, 4);
  const tables = await tablesIn(sql);
  for (const name of ["campaign_runs", "brand_models", "users", "campaign_orders", "spend_quotas"]) assert.ok(tables.includes(name), name);
});

test("a new process makes one request when the tables are up to date, and changes nothing", async (t) => {
  const { sql, requests } = await emptyDatabase(t);
  await (await newProcess(sql)).ensureCampaignSchema();
  requests.length = 0;
  const second = await newProcess(sql);
  await second.ensureCampaignSchema();
  assert.equal(requests.length, 1);
  assert.doesNotMatch(requests.flat().join("\n"), /ALTER|campaign_/);
  await second.ensureCampaignSchema();
  assert.equal(requests.length, 1);
});

test("processes that start together can all set up the tables", async (t) => {
  const { sql } = await emptyDatabase(t);
  const together = async () => {
    const started = [await newProcess(sql), await newProcess(sql), await newProcess(sql)];
    return Promise.all(started.map((db) => db.ensureCampaignSchema()));
  };
  await together(); // an empty database, as on the first start
  await together(); // the same tables again, as on every later one
  assert.ok((await tablesIn(sql)).includes("campaign_runs"));
});

test("changed statements are applied again, and only once", async (t) => {
  const { sql, requests } = await emptyDatabase(t);
  const first = ["CREATE TABLE IF NOT EXISTS example (id integer)"];
  const changed = [...first, "ALTER TABLE example ADD COLUMN IF NOT EXISTS name text"];
  await (await newProcess(sql)).ensureSchema("example", first);
  await (await newProcess(sql)).ensureSchema("example", changed);
  assert.deepEqual(await sql`INSERT INTO example (id, name) VALUES (1, 'added') RETURNING name`, [{ name: "added" }]);
  requests.length = 0;
  await (await newProcess(sql)).ensureSchema("example", changed);
  assert.equal(requests.length, 1);
});

test("each group of tables has its own version", async (t) => {
  const { sql, requests } = await emptyDatabase(t);
  const groups = [["one", ["CREATE TABLE IF NOT EXISTS one (id integer)"]], ["two", ["CREATE TABLE IF NOT EXISTS two (id integer)"]]];
  for (const [name, statements] of groups) await (await newProcess(sql)).ensureSchema(name, statements);
  requests.length = 0;
  const next = await newProcess(sql);
  for (const [name, statements] of groups) await next.ensureSchema(name, statements);
  assert.equal(requests.length, 2);
});

test("a setup that fails keeps nothing, and the next call tries again", async (t) => {
  const { sql } = await emptyDatabase(t);
  const broken = ["CREATE TABLE example (id integer)", "SELECT 1 / 0"];
  const db = await newProcess(sql);
  await assert.rejects(db.ensureSchema("example", broken), /division by zero/);
  assert.ok(!(await tablesIn(sql)).includes("example"));
  await assert.rejects((await newProcess(sql)).ensureSchema("example", broken), /division by zero/);
  await db.ensureSchema("example", ["CREATE TABLE example (id integer)"]);
  assert.ok((await tablesIn(sql)).includes("example"));
});

// PGlite runs one transaction at a time, so it can't show two processes creating the same table at
// once. In Postgres, "IF NOT EXISTS" doesn't prevent that: one of them fails on a duplicate key. This
// lock does, so each request must take it first.
test("every setup request starts by taking the lock that makes processes take turns", async (t) => {
  const { sql, requests } = await emptyDatabase(t);
  await (await newProcess(sql)).ensureCampaignSchema();
  assert.equal(requests.length, 2);
  for (const statements of requests) assert.match(statements[0], /^SELECT pg_advisory_xact_lock\(/);
});
