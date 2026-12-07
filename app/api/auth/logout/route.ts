import { ensureAccountSchema } from "@/lib/accounts/schema";
import { clearedSessionCookie, endSession } from "@/lib/auth/session";
import { errorResponse } from "@/lib/http";

export async function POST(request: Request) {
  try {
    await ensureAccountSchema();
    await endSession(request);
    return Response.json({ ok: true }, { headers: { "Set-Cookie": clearedSessionCookie() } });
  } catch (error) {
    return errorResponse(error);
  }
}
