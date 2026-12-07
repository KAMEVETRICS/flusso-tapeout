import { ensureAccountSchema } from "@/lib/accounts/schema";
import { workspacesOf } from "@/lib/accounts/store";
import { sessionWallet } from "@/lib/auth/session";
import { errorResponse, HttpError } from "@/lib/http";

// Who is signed in, and their workspaces. The session cookie is HttpOnly, so the page asks here.
export async function GET(request: Request) {
  try {
    await ensureAccountSchema();
    const wallet = await sessionWallet(request);
    if (!wallet) throw new HttpError(401, "Not signed in.");
    return Response.json({ wallet, workspaces: await workspacesOf(wallet) });
  } catch (error) {
    return errorResponse(error);
  }
}
