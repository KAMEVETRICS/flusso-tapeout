// The workspace API's route logic, kept out of app/ so tests can call it with a fake session and
// store. Every change is written to the workspace's activity log; secrets never are.
import { getAddress, isAddress, type Address } from "viem";
import { z } from "zod";
import { sessionWallet } from "../auth/session";
import { errorResponse, readJson } from "../http";
import { requireAccess, requireWallet } from "./guard";
import type { Action } from "./permissions";
import { ensureAccountSchema } from "./schema";
import { dbAccountStore, type AccountStore } from "./store";

export type AccountDeps = {
  session: (request: Request) => Promise<Address | null>;
  ensureSchema: () => Promise<void>;
  store: AccountStore;
};
const defaults: AccountDeps = { session: sessionWallet, ensureSchema: ensureAccountSchema, store: dbAccountStore };

const WalletSchema = z.string().refine((value) => isAddress(value), "must be a wallet address").transform((value) => getAddress(value));
const TeamSchema = z.object({ name: z.string().trim().min(2).max(80) });
const RoleChangeSchema = z.object({ wallet: WalletSchema, role: z.enum(["admin", "member"]) });
const MemberSchema = z.object({ wallet: WalletSchema });
const InviteSchema = z.object({ role: z.enum(["admin", "member"]) });
const NewKeySchema = z.object({ name: z.string().trim().min(1).max(80), publisherIds: z.array(z.string().min(1)).min(1).max(50) });
const KeySchema = z.object({ keyId: z.string().min(1) });

async function body<T>(request: Request, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T> {
  return schema.parse(await readJson(request));
}

async function guarded(request: Request, workspaceId: string, action: Action, deps: AccountDeps) {
  await deps.ensureSchema();
  return requireAccess(request, workspaceId, action, { session: deps.session, memberRole: deps.store.memberRole });
}

async function respond(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    return errorResponse(error);
  }
}

export const workspacesGet = (request: Request, deps = defaults) => respond(async () => {
  await deps.ensureSchema();
  const wallet = await requireWallet(request, deps.session);
  return Response.json({ workspaces: await deps.store.workspacesOf(wallet) });
});

export const workspacesPost = (request: Request, deps = defaults) => respond(async () => {
  await deps.ensureSchema();
  const wallet = await requireWallet(request, deps.session);
  const { name } = await body(request, TeamSchema);
  const { id } = await deps.store.createTeam(name, wallet);
  await deps.store.logActivity(id, wallet, "workspace.created", { name, kind: "team" });
  return Response.json({ id }, { status: 201 });
});

export const membersGet = (request: Request, workspaceId: string, deps = defaults) => respond(async () => {
  await guarded(request, workspaceId, "view", deps);
  return Response.json({ members: await deps.store.members(workspaceId) });
});

export const membersPatch = (request: Request, workspaceId: string, deps = defaults) => respond(async () => {
  const { wallet } = await guarded(request, workspaceId, "manage_members", deps);
  const change = await body(request, RoleChangeSchema);
  await deps.store.setMemberRole(workspaceId, change.wallet, change.role);
  await deps.store.logActivity(workspaceId, wallet, "member.role_changed", { wallet: change.wallet, role: change.role });
  return Response.json({ ok: true });
});

// Removing someone else needs manage_members; anyone but the owner may leave.
export const membersDelete = (request: Request, workspaceId: string, deps = defaults) => respond(async () => {
  await deps.ensureSchema();
  const actor = await requireWallet(request, deps.session);
  const target = (await body(request, MemberSchema)).wallet;
  await guarded(request, workspaceId, target === actor ? "view" : "manage_members", deps);
  await deps.store.removeMember(workspaceId, target);
  await deps.store.logActivity(workspaceId, actor, target === actor ? "member.left" : "member.removed", { wallet: target });
  return Response.json({ ok: true });
});

export const createInvitePost = (request: Request, workspaceId: string, deps = defaults) => respond(async () => {
  const { wallet } = await guarded(request, workspaceId, "manage_members", deps);
  const { role } = await body(request, InviteSchema);
  const invite = await deps.store.createInvite(workspaceId, role, wallet);
  await deps.store.logActivity(workspaceId, wallet, "invite.created", { role, expiresAt: invite.expiresAt.toISOString() });
  return Response.json({ url: invite.url, expiresAt: invite.expiresAt.toISOString() }, { status: 201 });
});

export const acceptInvitePost = (request: Request, token: string, deps = defaults) => respond(async () => {
  await deps.ensureSchema();
  const wallet = await requireWallet(request, deps.session);
  const { workspaceId } = await deps.store.acceptInvite(token, wallet);
  await deps.store.logActivity(workspaceId, wallet, "invite.accepted", { wallet });
  return Response.json({ workspaceId });
});

export const apiKeysGet = (request: Request, workspaceId: string, deps = defaults) => respond(async () => {
  await guarded(request, workspaceId, "manage_api_keys", deps);
  return Response.json({ keys: await deps.store.apiKeys(workspaceId) });
});

export const apiKeysPost = (request: Request, workspaceId: string, deps = defaults) => respond(async () => {
  const { wallet } = await guarded(request, workspaceId, "manage_api_keys", deps);
  const input = await body(request, NewKeySchema);
  const created = await deps.store.createApiKey(workspaceId, input.name, input.publisherIds, wallet);
  await deps.store.logActivity(workspaceId, wallet, "api_key.created", { keyId: created.id, name: input.name, publisherIds: input.publisherIds });
  return Response.json({ id: created.id, key: created.key }, { status: 201 });
});

export const apiKeysDelete = (request: Request, workspaceId: string, deps = defaults) => respond(async () => {
  const { wallet } = await guarded(request, workspaceId, "manage_api_keys", deps);
  const { keyId } = await body(request, KeySchema);
  await deps.store.revokeApiKey(workspaceId, keyId);
  await deps.store.logActivity(workspaceId, wallet, "api_key.revoked", { keyId });
  return Response.json({ ok: true });
});

export const activityGet = (request: Request, workspaceId: string, deps = defaults) => respond(async () => {
  await guarded(request, workspaceId, "view", deps);
  return Response.json({ activity: await deps.store.activity(workspaceId) });
});
