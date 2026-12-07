import { membersDelete, membersGet, membersPatch } from "@/lib/accounts/handlers";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  return membersGet(request, (await context.params).id);
}

export async function PATCH(request: Request, context: Context) {
  return membersPatch(request, (await context.params).id);
}

export async function DELETE(request: Request, context: Context) {
  return membersDelete(request, (await context.params).id);
}
