import { acceptInvitePost } from "@/lib/accounts/handlers";

// Accepting an invite link as the signed-in wallet.
export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  return acceptInvitePost(request, (await context.params).token);
}
