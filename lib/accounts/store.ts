// Workspaces, members, invites, API keys and the activity log in Postgres. Wallets are stored in
// lowercase. Invite tokens and API keys are random, shown once, and stored only as SHA-256 hashes.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getAddress, type Address } from "viem";
import { appUrl } from "../app-url";
import { getDatabase } from "../db";
import { HttpError } from "../http";
import type { Role } from "./permissions";

export const INVITE_DAYS = 7;
const DAY_MS = 86_400_000;
const API_KEY_PATTERN = /^flk_[A-Za-z0-9_-]{43}$/;

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const walletKey = (wallet: string) => getAddress(wallet).toLowerCase();
const iso = (value: string | Date | null) => (value === null ? null : new Date(value).toISOString());
// jsonb comes back parsed from Neon and PGlite; tolerate a driver that returns text.
const json = <T>(value: unknown): T => (typeof value === "string" ? JSON.parse(value) : value) as T;

export type WorkspaceSummary = { id: string; name: string; kind: "individual" | "team"; role: Role };
export type Member = { wallet: Address; role: Role; joinedAt: string };
export type ApiKeySummary = { id: string; name: string; publisherIds: string[]; createdBy: Address; createdAt: string; revokedAt: string | null };
export type ActivityEntry = { id: string; actor: string; action: string; detail: Record<string, unknown>; createdAt: string };

export async function memberRole(workspaceId: string, wallet: string): Promise<Role | null> {
  const rows = await getDatabase()`SELECT role FROM workspace_members WHERE workspace_id = ${workspaceId} AND wallet = ${walletKey(wallet)}` as Array<{ role: Role }>;
  return rows[0]?.role ?? null;
}

export async function workspacesOf(wallet: string): Promise<WorkspaceSummary[]> {
  const rows = await getDatabase()`
    SELECT w.id, w.name, w.kind, m.role FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.wallet = ${walletKey(wallet)} ORDER BY w.created_at, w.id
  ` as WorkspaceSummary[];
  return rows.map((row) => ({ id: row.id, name: row.name, kind: row.kind, role: row.role }));
}

export async function createTeam(name: string, owner: string): Promise<{ id: string }> {
  const id = randomUUID();
  await getDatabase()`
    WITH workspace AS (
      INSERT INTO workspaces (id, name, kind, owner_wallet) VALUES (${id}, ${name}, 'team', ${walletKey(owner)})
      RETURNING id, owner_wallet
    )
    INSERT INTO workspace_members (workspace_id, wallet, role) SELECT id, owner_wallet, 'owner' FROM workspace
  `;
  return { id };
}

export async function members(workspaceId: string): Promise<Member[]> {
  const rows = await getDatabase()`
    SELECT wallet, role, joined_at FROM workspace_members WHERE workspace_id = ${workspaceId}
    ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, joined_at, wallet
  ` as Array<{ wallet: string; role: Role; joined_at: string | Date }>;
  return rows.map((row) => ({ wallet: getAddress(row.wallet), role: row.role, joinedAt: iso(row.joined_at) as string }));
}

async function existingMember(workspaceId: string, wallet: string, refusal: string) {
  const role = await memberRole(workspaceId, wallet);
  if (!role) throw new HttpError(404, "That wallet is not a member of this workspace.");
  if (role === "owner") throw new HttpError(400, refusal);
}

export async function setMemberRole(workspaceId: string, wallet: string, role: "admin" | "member"): Promise<void> {
  await existingMember(workspaceId, wallet, "The owner's role cannot change.");
  await getDatabase()`UPDATE workspace_members SET role = ${role} WHERE workspace_id = ${workspaceId} AND wallet = ${walletKey(wallet)} AND role <> 'owner'`;
}

// The keys the member made go with them (and resolveApiKey refuses them in any case).
export async function removeMember(workspaceId: string, wallet: string): Promise<void> {
  await existingMember(workspaceId, wallet, "The owner cannot be removed from the workspace.");
  const sql = getDatabase();
  await sql`DELETE FROM workspace_members WHERE workspace_id = ${workspaceId} AND wallet = ${walletKey(wallet)} AND role <> 'owner'`;
  await sql`UPDATE api_keys SET revoked_at = now() WHERE workspace_id = ${workspaceId} AND created_by = ${walletKey(wallet)} AND revoked_at IS NULL`;
}

// A link that adds one wallet to a team workspace: valid for 7 days, used once.
export async function createInvite(workspaceId: string, role: "admin" | "member", createdBy: Address | string): Promise<{ url: string; expiresAt: Date }> {
  const sql = getDatabase();
  const workspace = await sql`SELECT kind FROM workspaces WHERE id = ${workspaceId}` as Array<{ kind: string }>;
  if (!workspace[0]) throw new HttpError(404, "Workspace not found.");
  if (workspace[0].kind !== "team") throw new HttpError(400, "Only a team workspace takes invites; an Individual workspace has one member.");
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + INVITE_DAYS * DAY_MS);
  await sql`INSERT INTO invites (token_hash, workspace_id, role, created_by, expires_at) VALUES (${sha256(token)}, ${workspaceId}, ${role}, ${walletKey(createdBy)}, ${expiresAt.toISOString()})`;
  return { url: appUrl().origin + "/invite/" + token, expiresAt };
}

// Uses the invite up and adds the wallet in one statement. A wallet that is already a member keeps
// its role, and the invite is still used up.
export async function acceptInvite(token: string, wallet: Address | string): Promise<{ workspaceId: string }> {
  const key = walletKey(wallet);
  const rows = await getDatabase()`
    WITH used AS (
      UPDATE invites SET used_by = ${key}, used_at = now()
      WHERE token_hash = ${sha256(token)} AND used_at IS NULL AND expires_at > now()
      RETURNING workspace_id, role
    ), joined AS (
      INSERT INTO workspace_members (workspace_id, wallet, role)
      SELECT workspace_id, ${key}, role FROM used
      ON CONFLICT (workspace_id, wallet) DO NOTHING
      RETURNING workspace_id
    )
    SELECT workspace_id FROM used
  ` as Array<{ workspace_id: string }>;
  if (!rows[0]) throw new HttpError(404, "This invite link is not valid: it may have expired or been used already.");
  return { workspaceId: rows[0].workspace_id };
}

// "flk_" + 32 random bytes. The key is returned once; only its hash is kept. A key works only for the
// publishers it names, all of which must belong to the workspace.
export async function createApiKey(workspaceId: string, name: string, publisherIds: string[], createdBy: Address | string): Promise<{ id: string; key: string }> {
  const sql = getDatabase();
  const ids = [...new Set(publisherIds)];
  if (!ids.length) throw new HttpError(400, "Choose at least one publisher this key may use.");
  const found = await sql`
    SELECT id FROM publishers WHERE workspace_id = ${workspaceId}
    AND id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  ` as unknown[];
  if (found.length !== ids.length) throw new HttpError(400, "A key can only use publishers of this workspace.");
  const id = randomUUID();
  const key = "flk_" + randomBytes(32).toString("base64url");
  await sql`
    INSERT INTO api_keys (id, workspace_id, name, key_hash, publisher_ids, created_by)
    VALUES (${id}, ${workspaceId}, ${name}, ${sha256(key)}, ${JSON.stringify(ids)}::jsonb, ${walletKey(createdBy)})
  `;
  return { id, key };
}

export async function apiKeys(workspaceId: string): Promise<ApiKeySummary[]> {
  const rows = await getDatabase()`
    SELECT id, name, publisher_ids, created_by, created_at, revoked_at FROM api_keys
    WHERE workspace_id = ${workspaceId} ORDER BY created_at DESC, id
  ` as Array<{ id: string; name: string; publisher_ids: unknown; created_by: string; created_at: string | Date; revoked_at: string | Date | null }>;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    publisherIds: json<string[]>(row.publisher_ids),
    createdBy: getAddress(row.created_by),
    createdAt: iso(row.created_at) as string,
    revokedAt: iso(row.revoked_at)
  }));
}

// A key acts with its creator's standing: it works only while the creator is still in the workspace
// with a role that may manage API keys.
export async function resolveApiKey(key: string): Promise<{ keyId: string; workspaceId: string; publisherIds: string[] } | null> {
  if (!API_KEY_PATTERN.test(key)) return null;
  const rows = await getDatabase()`
    SELECT k.id, k.workspace_id, k.publisher_ids FROM api_keys k
    JOIN workspace_members m ON m.workspace_id = k.workspace_id AND m.wallet = k.created_by
    WHERE k.key_hash = ${sha256(key)} AND k.revoked_at IS NULL AND m.role IN ('owner', 'admin')
  ` as Array<{ id: string; workspace_id: string; publisher_ids: unknown }>;
  return rows[0] ? { keyId: rows[0].id, workspaceId: rows[0].workspace_id, publisherIds: json<string[]>(rows[0].publisher_ids) } : null;
}

export async function revokeApiKey(workspaceId: string, keyId: string): Promise<void> {
  const rows = await getDatabase()`
    UPDATE api_keys SET revoked_at = now() WHERE id = ${keyId} AND workspace_id = ${workspaceId} AND revoked_at IS NULL RETURNING id
  ` as unknown[];
  if (!rows.length) throw new HttpError(404, "No active API key with that ID in this workspace.");
}

export async function logActivity(workspaceId: string, actor: string, action: string, detail: object): Promise<void> {
  await getDatabase()`INSERT INTO activity_log (workspace_id, actor, action, detail) VALUES (${workspaceId}, ${actor}, ${action}, ${JSON.stringify(detail)}::jsonb)`;
}

export async function activity(workspaceId: string, limit = 100): Promise<ActivityEntry[]> {
  const rows = await getDatabase()`
    SELECT id, actor, action, detail, created_at FROM activity_log WHERE workspace_id = ${workspaceId}
    ORDER BY created_at DESC, id DESC LIMIT ${limit}
  ` as Array<{ id: string | number; actor: string; action: string; detail: unknown; created_at: string | Date }>;
  return rows.map((row) => ({ id: String(row.id), actor: row.actor, action: row.action, detail: json<Record<string, unknown>>(row.detail), createdAt: iso(row.created_at) as string }));
}

export const dbAccountStore = {
  memberRole, workspacesOf, createTeam, members, setMemberRole, removeMember, createInvite, acceptInvite,
  createApiKey, apiKeys, resolveApiKey, revokeApiKey, logActivity, activity
};
export type AccountStore = typeof dbAccountStore;
