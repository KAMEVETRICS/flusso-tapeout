import { errorResponse, jsonResponse } from "@/lib/http";
import { requirePublisherAccess } from "@/lib/publishers/access";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { publisher } = await requirePublisherAccess(request, (await context.params).id, "view");
    return jsonResponse({ publisher });
  } catch (error) {
    return errorResponse(error);
  }
}
