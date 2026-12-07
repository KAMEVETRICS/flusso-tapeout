import type { Address } from "viem";
import { requireAccess } from "../accounts/guard";
import type { Action, Role } from "../accounts/permissions";
import { ensureAccountSchema } from "../accounts/schema";
import { HttpError } from "../http";
import { getPublisher, type PublisherRecord } from "./store";

// The publisher, when the signed-in wallet's role in its workspace allows the action.
export async function requirePublisherAccess(request: Request, publisherId: string, action: Action): Promise<{ publisher: PublisherRecord; wallet: Address; role: Role }> {
  await ensureAccountSchema();
  const publisher = await getPublisher(publisherId);
  if (!publisher) throw new HttpError(404, "Publisher not found.");
  const access = await requireAccess(request, publisher.workspaceId, action);
  return { publisher, ...access };
}
