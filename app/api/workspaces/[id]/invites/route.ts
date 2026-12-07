import { createInvitePost } from "@/lib/accounts/handlers";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return createInvitePost(request, (await context.params).id);
}
