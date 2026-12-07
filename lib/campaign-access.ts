// Who may read or change a saved campaign through the campaign routes (pack, exports, sections,
// performance, visuals, claim repair). Paid campaigns and studio campaigns share one table, so every
// one of those routes asks here first.
import type { Address } from "viem";
import { requireAccess } from "./accounts/guard";
import type { Role } from "./accounts/permissions";
import { ensureAccountSchema } from "./accounts/schema";
import { memberRole } from "./accounts/store";
import { sessionWallet } from "./auth/session";
import { ensureCampaignSchema, getDatabase } from "./db";
import { HttpError } from "./http";
import { DELIVERABLE_STATUSES } from "./payments/deliverables";
import type { OrderStatus } from "./payments/orders";
import { STUDIO_SIGN_IN, studioEnabled } from "./studio";

// ownerWallet is set on studio campaigns only: the wallet that generated it, lower-case.
export type CampaignScope = { workspaceId: string | null; orderStatus: OrderStatus | null; ownerWallet: string | null };

export type CampaignAccessDeps = {
  session: (request: Request) => Promise<Address | null>;
  memberRole: (workspaceId: string, wallet: string) => Promise<Role | null>;
  campaignScope: (id: string) => Promise<CampaignScope | null>;
  studio: () => boolean;
};

// The campaign's workspace (null for a studio campaign) and its order's status, if it was ordered.
export async function campaignScope(id: string): Promise<CampaignScope | null> {
  await ensureCampaignSchema();
  await ensureAccountSchema();
  const rows = await getDatabase()`
    SELECT r.workspace_id, r.owner_wallet, o.status
    FROM campaign_runs r LEFT JOIN campaign_orders o ON o.id = r.id
    WHERE r.id = ${id}
    LIMIT 1
  ` as Array<{ workspace_id: string | null; owner_wallet: string | null; status: OrderStatus | null }>;
  if (!rows[0]) return null;
  return { workspaceId: rows[0].workspace_id, orderStatus: rows[0].status, ownerWallet: rows[0].owner_wallet };
}

const defaults: CampaignAccessDeps = { session: sessionWallet, memberRole, campaignScope, studio: () => studioEnabled() };

// A studio campaign exists only while the studio is on, and only for the wallet that generated it;
// to anyone else it does not exist (one saved before owners were recorded exists for no one). A paid campaign needs a signed-in member of
// its workspace, opens once its order has finished, and is never changed here: only its
// verification loop changes it, so what the receipt hashes is what the circuit checked.
export async function requireCampaignAccess(request: Request, id: string, mode: "read" | "change", deps: CampaignAccessDeps = defaults): Promise<CampaignScope> {
  const scope = await deps.campaignScope(id);
  if (!scope) throw new HttpError(404, "Campaign not found.");
  if (scope.workspaceId === null) {
    if (!deps.studio()) throw new HttpError(404, "Campaign not found.");
    const wallet = await deps.session(request);
    if (!wallet) throw new HttpError(401, STUDIO_SIGN_IN);
    if (!scope.ownerWallet || scope.ownerWallet.toLowerCase() !== wallet.toLowerCase()) throw new HttpError(404, "Campaign not found.");
    return scope;
  }
  await requireAccess(request, scope.workspaceId, "view", { session: deps.session, memberRole: deps.memberRole });
  if (mode === "change") throw new HttpError(409, "A paid campaign is changed only by its verification loop.");
  if (!scope.orderStatus || !DELIVERABLE_STATUSES.has(scope.orderStatus)) {
    throw new HttpError(409, `The posts are ready once the campaign is published or held; it is ${scope.orderStatus ?? "not ordered"}.`);
  }
  return scope;
}
