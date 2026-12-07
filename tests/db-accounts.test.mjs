// Account storage against a real Postgres: PGlite in-process, or the Neon branch in TEST_DATABASE_URL.
/* global Request */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import process from "node:process";
import { after, before, test } from "node:test";
import { useTestDatabase } from "./helpers/test-database.mjs";

process.env.PUBLIC_BASE_URL = "https://flusso.example";
let database;
let accounts;
before(async () => {
  database = await useTestDatabase();
  const { ensureAccountSchema } = await import("../lib/accounts/schema.ts");
  await ensureAccountSchema();
  accounts = {
    ...(await import("../lib/accounts/users.ts")),
    ...(await import("../lib/accounts/store.ts")),
    ...(await import("../lib/auth/session.ts")),
    ...(await import("../lib/auth/nonces.ts"))
  };
});
after(async () => { await database.close(); });

const newWallet = () => "0x" + randomBytes(20).toString("hex");
async function publisherIn(workspaceId) {
  const id = "pub-" + randomBytes(6).toString("hex");
  await database.sql`INSERT INTO publishers (id, workspace_id, kind, name, authority_wallet, limits) VALUES (${id}, ${workspaceId}, 'brand', 'Brand', ${newWallet()}, ${JSON.stringify({})}::jsonb)`;
  return id;
}

test("first sign-in creates an Individual workspace", async () => {
  const wallet = newWallet();
  const first = await accounts.ensureUser(wallet);
  const again = await accounts.ensureUser(wallet);
  assert.equal(first.created, true);
  assert.equal(again.created, false);
  const rows = await database.sql`SELECT w.id, w.kind, w.owner_wallet, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.wallet = ${wallet}`;
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].kind, rows[0].owner_wallet, rows[0].role], ["individual", wallet, "owner"]);
  assert.equal(first.workspaceId, rows[0].id);
});

test("a session survives a round trip through the database, ends, and expires", async () => {
  const wallet = newWallet();
  await accounts.ensureUser(wallet);
  const { token } = await accounts.createSession(wallet);
  const request = new Request("https://flusso.example/", { headers: { cookie: accounts.SESSION_COOKIE + "=" + token } });
  assert.equal((await accounts.sessionWallet(request))?.toLowerCase(), wallet);
  const later = { store: accounts.dbSessionStore, now: () => new Date(Date.now() + 31 * 86_400_000) };
  assert.equal(await accounts.sessionWallet(request, later), null);
  await accounts.endSession(request);
  assert.equal(await accounts.sessionWallet(request), null);
});

test("a login nonce can be used once, and not after it expires", async () => {
  const fresh = randomBytes(12).toString("hex");
  const expired = randomBytes(12).toString("hex");
  await accounts.storeLoginNonce(fresh, new Date(Date.now() + 60_000));
  await accounts.storeLoginNonce(expired, new Date(Date.now() - 1_000));
  assert.equal(await accounts.consumeLoginNonce(fresh), true);
  assert.equal(await accounts.consumeLoginNonce(fresh), false);
  assert.equal(await accounts.consumeLoginNonce(expired), false);
});

test("creating a team makes its creator the owner", async () => {
  const owner = newWallet();
  await accounts.ensureUser(owner);
  const { id } = await accounts.createTeam("Growth team", owner);
  assert.equal(await accounts.memberRole(id, owner), "owner");
  const mine = await accounts.workspacesOf(owner);
  assert.deepEqual(mine.map((w) => [w.kind, w.role]).sort(), [["individual", "owner"], ["team", "owner"]]);
});

test("an invite works once and expires after 7 days", async () => {
  const owner = newWallet();
  const guest = newWallet();
  const late = newWallet();
  for (const wallet of [owner, guest, late]) await accounts.ensureUser(wallet);
  const { id } = await accounts.createTeam("Team", owner);

  const { url, expiresAt } = await accounts.createInvite(id, "admin", owner);
  assert.match(url, /^https:\/\/flusso\.example\/invite\/[A-Za-z0-9_-]{43}$/);
  const days = (expiresAt.getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 6.99 && days <= 7, String(days));
  const token = url.split("/").pop();
  const stored = await database.sql`SELECT token_hash FROM invites WHERE workspace_id = ${id}`;
  assert.notEqual(stored[0].token_hash, token, "only a hash of the token is stored");

  assert.deepEqual(await accounts.acceptInvite(token, guest), { workspaceId: id });
  assert.equal(await accounts.memberRole(id, guest), "admin");
  await assert.rejects(accounts.acceptInvite(token, late), /not valid/);
  assert.equal(await accounts.memberRole(id, late), null);

  const second = await accounts.createInvite(id, "member", owner);
  await database.sql`UPDATE invites SET expires_at = now() - interval '1 second' WHERE used_at IS NULL AND workspace_id = ${id}`;
  await assert.rejects(accounts.acceptInvite(second.url.split("/").pop(), late), /not valid/);
});

test("an Individual workspace takes no invites", async () => {
  const owner = newWallet();
  const { workspaceId } = await accounts.ensureUser(owner);
  await assert.rejects(accounts.createInvite(workspaceId, "member", owner), /team/);
});

test("a revoked key resolves to null", async () => {
  const owner = newWallet();
  const { workspaceId } = await accounts.ensureUser(owner);
  const publisherId = await publisherIn(workspaceId);
  const { id, key } = await accounts.createApiKey(workspaceId, "Research agent", [publisherId], owner);
  assert.match(key, /^flk_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(await accounts.resolveApiKey(key), { keyId: id, workspaceId, publisherIds: [publisherId] });
  const listed = await accounts.apiKeys(workspaceId);
  assert.equal(JSON.stringify(listed).includes(key), false, "the key itself is never listed");
  await accounts.revokeApiKey(workspaceId, id);
  assert.equal(await accounts.resolveApiKey(key), null);
  assert.equal(await accounts.resolveApiKey("flk_" + "x".repeat(43)), null);
});

test("an API key can only name publishers of its own workspace", async () => {
  const owner = newWallet();
  const other = newWallet();
  const { workspaceId } = await accounts.ensureUser(owner);
  const { workspaceId: otherWorkspace } = await accounts.ensureUser(other);
  const foreign = await publisherIn(otherWorkspace);
  await assert.rejects(accounts.createApiKey(workspaceId, "Agent", [foreign], owner), /publisher/);
  await assert.rejects(accounts.createApiKey(workspaceId, "Agent", [], owner), /publisher/);
});

test("members can be re-roled and removed, but never the owner", async () => {
  const owner = newWallet();
  const member = newWallet();
  for (const wallet of [owner, member]) await accounts.ensureUser(wallet);
  const { id } = await accounts.createTeam("Team", owner);
  const { url } = await accounts.createInvite(id, "member", owner);
  await accounts.acceptInvite(url.split("/").pop(), member);
  await accounts.setMemberRole(id, member, "admin");
  assert.equal(await accounts.memberRole(id, member), "admin");
  await assert.rejects(accounts.setMemberRole(id, owner, "member"), /owner/);
  await assert.rejects(accounts.removeMember(id, owner), /owner/);
  await accounts.removeMember(id, member);
  assert.equal(await accounts.memberRole(id, member), null);
  assert.deepEqual((await accounts.members(id)).map((m) => m.role), ["owner"]);
});

// A key acts with its creator's standing: it stops when the creator leaves the workspace or can no longer
// manage API keys, and removing a member revokes the keys they made.
test("an API key stops working once its creator is removed or loses the right to manage keys", async () => {
  const owner = newWallet();
  const admin = newWallet();
  for (const wallet of [owner, admin]) await accounts.ensureUser(wallet);
  const { id } = await accounts.createTeam("Agents team", owner);
  await accounts.acceptInvite((await accounts.createInvite(id, "admin", owner)).url.split("/").pop(), admin);
  const publisherId = await publisherIn(id);
  const first = await accounts.createApiKey(id, "Admin's agent", [publisherId], admin);
  const second = await accounts.createApiKey(id, "Admin's other agent", [publisherId], admin);
  const owners = await accounts.createApiKey(id, "Owner's agent", [publisherId], owner);
  assert.ok(await accounts.resolveApiKey(first.key));

  await accounts.setMemberRole(id, admin, "member");
  assert.equal(await accounts.resolveApiKey(first.key), null, "a member may not manage API keys, so its keys stop");
  await accounts.setMemberRole(id, admin, "admin");
  assert.ok(await accounts.resolveApiKey(first.key), "back to admin, back to working");

  await accounts.removeMember(id, admin);
  assert.equal(await accounts.resolveApiKey(first.key), null);
  assert.equal(await accounts.resolveApiKey(second.key), null);
  const listed = await accounts.apiKeys(id);
  assert.ok(listed.filter((key) => key.createdBy.toLowerCase() === admin).every((key) => key.revokedAt), "and they are shown as revoked");
  assert.ok(await accounts.resolveApiKey(owners.key), "other members' keys keep working");
});

test("activity is logged newest first", async () => {
  const owner = newWallet();
  const { workspaceId } = await accounts.ensureUser(owner);
  await accounts.logActivity(workspaceId, owner, "publisher.created", { name: "Brand" });
  await accounts.logActivity(workspaceId, owner, "api_key.created", { name: "Agent" });
  const entries = await accounts.activity(workspaceId);
  assert.deepEqual(entries.map((e) => e.action), ["api_key.created", "publisher.created"]);
  assert.deepEqual(entries[1].detail, { name: "Brand" });
});

test("the operator's OKB spend adds up per UTC day", async () => {
  const { addOkbSpend, okbSpentToday } = await import("../lib/chain/runtime.ts");
  const before = await okbSpentToday();
  await addOkbSpend(1_000_000_000_000_000n);
  await addOkbSpend(250_000_000_000_000_000n);
  assert.equal(await okbSpentToday(), before + 251_000_000_000_000_000n);
});
