import { randomUUID } from "node:crypto";
import { getAddress } from "viem";
import { getDatabase } from "../db";

export const INDIVIDUAL_WORKSPACE_NAME = "Personal";

// The wallet's user row. A wallet signing in for the first time also gets an Individual workspace it
// owns, in the same statement, so a user never exists without one.
export async function ensureUser(wallet: string): Promise<{ created: boolean; workspaceId: string | null }> {
  const key = getAddress(wallet).toLowerCase();
  const rows = await getDatabase()`
    WITH new_user AS (
      INSERT INTO users (wallet) VALUES (${key}) ON CONFLICT (wallet) DO NOTHING RETURNING wallet
    ), workspace AS (
      INSERT INTO workspaces (id, name, kind, owner_wallet)
      SELECT ${randomUUID()}, ${INDIVIDUAL_WORKSPACE_NAME}, 'individual', wallet FROM new_user
      RETURNING id, owner_wallet
    )
    INSERT INTO workspace_members (workspace_id, wallet, role)
    SELECT id, owner_wallet, 'owner' FROM workspace
    RETURNING workspace_id
  ` as Array<{ workspace_id: string }>;
  return rows[0] ? { created: true, workspaceId: rows[0].workspace_id } : { created: false, workspaceId: null };
}
