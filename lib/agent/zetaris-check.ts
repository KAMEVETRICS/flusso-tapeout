// Checks that the evidence agent's Zetaris tables can be read, without changing anything. Used by
// scripts/check-zetaris.ts, which deploy/smoke-test.sh runs.
import type { ZetarisRunner } from "./zetaris";
import { USL_TABLES, uslTableName } from "./zetaris-catalog";

export type TableCheck = { table: string; error: string | null };

// Reads at most one row from each table. An empty table passes: a new deployment has no campaigns yet.
export async function checkZetarisTables(run: ZetarisRunner): Promise<TableCheck[]> {
  const results: TableCheck[] = [];
  for (const { table } of USL_TABLES) {
    const name = uslTableName(table);
    try {
      await run("SELECT 1 FROM " + name + " LIMIT 1", { limit: 1, purpose: "check" });
      results.push({ table: name, error: null });
    } catch (error) {
      results.push({ table: name, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
