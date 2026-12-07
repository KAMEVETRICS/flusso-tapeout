// Can the evidence agent read each of its Zetaris tables? Read-only: it creates nothing and changes
// no files (unlike zetaris:explore). Exits non-zero unless every table answers, so deploy/smoke-test.sh
// can use it.
//   node --env-file-if-exists=.env.local --experimental-strip-types --no-warnings --import ./tests/resolve-ts.mjs scripts/check-zetaris.ts
import process from "node:process";
import { createZetarisRunner, zetarisConfigFromEnv } from "../lib/agent/zetaris";
import { checkZetarisTables } from "../lib/agent/zetaris-check";

const config = zetarisConfigFromEnv();
if (!config) throw new Error("Set ZETARIS_REST_URL and ZETARIS_API_KEY.");
const results = await checkZetarisTables(createZetarisRunner(config));
for (const { table, error } of results) console.log(error ? "FAIL " + table + ": " + error : "OK   " + table);
process.exit(results.some((result) => result.error) ? 1 : 0);
