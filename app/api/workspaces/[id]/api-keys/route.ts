import { apiKeysDelete, apiKeysGet, apiKeysPost } from "@/lib/accounts/handlers";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  return apiKeysGet(request, (await context.params).id);
}

export async function POST(request: Request, context: Context) {
  return apiKeysPost(request, (await context.params).id);
}

export async function DELETE(request: Request, context: Context) {
  return apiKeysDelete(request, (await context.params).id);
}
