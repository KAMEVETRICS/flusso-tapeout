import type { Address } from "viem";
import { sessionWallet } from "../auth/session";
import { HttpError } from "../http";
import { ACTION_WORDS, can, type Action, type Role } from "./permissions";
import { memberRole } from "./store";

export type GuardDeps = {
  session: (request: Request) => Promise<Address | null>;
  memberRole: (workspaceId: string, wallet: string) => Promise<Role | null>;
};
const defaults: GuardDeps = { session: sessionWallet, memberRole };

export async function requireWallet(request: Request, session: GuardDeps["session"] = sessionWallet): Promise<Address> {
  const wallet = await session(request);
  if (!wallet) throw new HttpError(401, "Sign in with your wallet first.");
  return wallet;
}

// The signed-in wallet and its role, when that role may take the action in the workspace.
export async function requireAccess(request: Request, workspaceId: string, action: Action, deps: GuardDeps = defaults): Promise<{ wallet: Address; role: Role }> {
  const wallet = await requireWallet(request, deps.session);
  const role = await deps.memberRole(workspaceId, wallet);
  if (!role) throw new HttpError(403, "You are not a member of this workspace.");
  if (!can(role, action)) throw new HttpError(403, `Your role (${role}) cannot ${ACTION_WORDS[action]} in this workspace.`);
  return { wallet, role };
}
