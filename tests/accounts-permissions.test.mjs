/* global Request */
import assert from "node:assert/strict";
import test from "node:test";
import { ACTIONS, can, ROLES } from "../lib/accounts/permissions.ts";
import { apiKeysPost, createInvitePost, membersDelete } from "../lib/accounts/handlers.ts";

const WORKSPACE = "ws-1";
const OWNER = "0x1111111111111111111111111111111111111111";
const ADMIN = "0x2222222222222222222222222222222222222222";
const MEMBER = "0x3333333333333333333333333333333333333333";
const STRANGER = "0x4444444444444444444444444444444444444444";

// A fake session and store: records every write, so a refused request can be shown to write nothing.
function fakeDeps(wallet) {
  const roles = { [OWNER.toLowerCase()]: "owner", [ADMIN.toLowerCase()]: "admin", [MEMBER.toLowerCase()]: "member" };
  const writes = [];
  const record = (name) => async (...args) => { writes.push([name, ...args]); return name === "createApiKey" ? { id: "key-1", key: "flk_new" } : name === "createInvite" ? { url: "https://flusso.example/invite/t", expiresAt: new Date() } : undefined; };
  return {
    writes,
    session: async () => wallet,
    ensureSchema: async () => {},
    store: {
      memberRole: async (workspaceId, who) => (workspaceId === WORKSPACE ? roles[who.toLowerCase()] ?? null : null),
      createApiKey: record("createApiKey"),
      createInvite: record("createInvite"),
      removeMember: record("removeMember"),
      logActivity: record("logActivity")
    }
  };
}
const post = (body) => new Request("https://flusso.example/api", { method: "POST", body: JSON.stringify(body) });

test("permission matrix", () => {
  const expected = {
    owner: { view: true, run_campaigns: true, manage_publishers: true, set_rules: true, manage_api_keys: true, manage_members: true },
    admin: { view: true, run_campaigns: true, manage_publishers: true, set_rules: true, manage_api_keys: true, manage_members: false },
    member: { view: true, run_campaigns: true, manage_publishers: false, set_rules: false, manage_api_keys: false, manage_members: false }
  };
  assert.deepEqual([...ROLES], ["owner", "admin", "member"]);
  assert.equal(ACTIONS.length, 6);
  for (const role of ROLES) for (const action of ACTIONS) assert.equal(can(role, action), expected[role][action], role + " / " + action);
});

test("a member gets 403 creating an API key", async () => {
  const deps = fakeDeps(MEMBER);
  const response = await apiKeysPost(post({ name: "Agent", publisherIds: ["pub-1"] }), WORKSPACE, deps);
  assert.equal(response.status, 403);
  assert.deepEqual(deps.writes, []);
});

test("an admin creates an API key, which is shown once and logged without the key", async () => {
  const deps = fakeDeps(ADMIN);
  const response = await apiKeysPost(post({ name: "Agent", publisherIds: ["pub-1"] }), WORKSPACE, deps);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { id: "key-1", key: "flk_new" });
  assert.deepEqual(deps.writes.map((w) => w[0]), ["createApiKey", "logActivity"]);
  assert.equal(JSON.stringify(deps.writes[1]).includes("flk_new"), false);
});

test("no session gets 401, and a stranger gets 403", async () => {
  assert.equal((await apiKeysPost(post({ name: "Agent", publisherIds: ["pub-1"] }), WORKSPACE, fakeDeps(null))).status, 401);
  assert.equal((await apiKeysPost(post({ name: "Agent", publisherIds: ["pub-1"] }), WORKSPACE, fakeDeps(STRANGER))).status, 403);
});

test("only the owner invites people", async () => {
  assert.equal((await createInvitePost(post({ role: "member" }), WORKSPACE, fakeDeps(ADMIN))).status, 403);
  const owner = fakeDeps(OWNER);
  const response = await createInvitePost(post({ role: "member" }), WORKSPACE, owner);
  assert.equal(response.status, 201);
  assert.equal((await createInvitePost(post({ role: "owner" }), WORKSPACE, fakeDeps(OWNER))).status, 400, "nobody is invited as owner");
});

test("a member may leave, but may not remove someone else", async () => {
  const leaving = fakeDeps(MEMBER);
  assert.equal((await membersDelete(post({ wallet: MEMBER }), WORKSPACE, leaving)).status, 200);
  assert.deepEqual(leaving.writes[0].slice(0, 3), ["removeMember", WORKSPACE, MEMBER]);
  const pushy = fakeDeps(MEMBER);
  assert.equal((await membersDelete(post({ wallet: ADMIN }), WORKSPACE, pushy)).status, 403);
  assert.deepEqual(pushy.writes, []);
});
