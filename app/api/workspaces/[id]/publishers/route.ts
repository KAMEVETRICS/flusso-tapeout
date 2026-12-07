import { requireAccess } from "@/lib/accounts/guard";
import { ensureAccountSchema } from "@/lib/accounts/schema";
import { logActivity } from "@/lib/accounts/store";
import { errorResponse, jsonResponse, readJson } from "@/lib/http";
import { createPublisher, listPublishers, type PublisherInput } from "@/lib/publishers/store";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  try {
    const { id } = await context.params;
    await ensureAccountSchema();
    await requireAccess(request, id, "view");
    return jsonResponse({ publishers: await listPublishers(id) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const { id } = await context.params;
    await ensureAccountSchema();
    const { wallet } = await requireAccess(request, id, "manage_publishers");
    const publisher = await createPublisher(id, (await readJson(request)) as PublisherInput);
    await logActivity(id, wallet, "publisher.created", { publisherId: publisher.id, name: publisher.name, kind: publisher.kind });
    return jsonResponse({ publisher }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
