// The app's database code, run for real in tests: an in-process Postgres (PGlite) behind the same
// tagged-template interface as Neon's sql, or the Neon branch in TEST_DATABASE_URL when it is set.
// Never DATABASE_URL.
import process from "node:process";
import { PGlite } from "@electric-sql/pglite";
import { neon } from "@neondatabase/serverless";
import { useDatabaseForTests } from "../../lib/db.ts";

function placeholders(strings) {
  let text = strings[0];
  for (let i = 1; i < strings.length; i += 1) text += "$" + i + strings[i];
  return text;
}

// Like Neon's sql: a tagged template or sql.query runs one parameterised statement when awaited, and
// sql.transaction runs a list of them atomically, returning each statement's rows.
export function pgliteSql(db) {
  const run = (runner, text, values) => runner.query(text, values).then((result) => result.rows);
  const statement = (text, values) => ({ text, values, then: (resolve, reject) => run(db, text, values).then(resolve, reject) });
  const sql = (strings, ...values) => statement(placeholders(strings), values);
  sql.query = (text, values = []) => statement(text, values);
  sql.transaction = (queries) => db.transaction(async (tx) => {
    const list = typeof queries === "function" ? queries(sql) : queries;
    const results = [];
    for (const query of list) results.push(await run(tx, query.text, query.values));
    return results;
  });
  return sql;
}

export async function useTestDatabase() {
  const url = process.env.TEST_DATABASE_URL?.trim();
  if (url) {
    const sql = neon(url);
    useDatabaseForTests(sql);
    return { sql, kind: "neon", close: async () => {} };
  }
  const db = new PGlite();
  await db.waitReady;
  const sql = pgliteSql(db);
  useDatabaseForTests(sql);
  return { sql, kind: "pglite", close: () => db.close() };
}
