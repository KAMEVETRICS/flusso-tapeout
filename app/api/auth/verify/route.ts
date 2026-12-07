import { z } from "zod";
import { ensureAccountSchema } from "@/lib/accounts/schema";
import { ensureUser } from "@/lib/accounts/users";
import { appUrl } from "@/lib/app-url";
import { consumeLoginNonce } from "@/lib/auth/nonces";
import { createSession, sessionCookie } from "@/lib/auth/session";
import { verifyLogin } from "@/lib/auth/siwe";
import { xLayerPublicClient } from "@/lib/chain/xlayer";
import { errorResponse, HttpError, readJson } from "@/lib/http";

const BodySchema = z.object({
  message: z.string().min(1).max(4000),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/, "must be a hex signature")
});

// Step 2 of sign-in: check the signed message, then start a session. A wallet's first sign-in also
// creates its Individual workspace.
export async function POST(request: Request) {
  try {
    const body = BodySchema.parse(await readJson(request, "Send a JSON body with the signed message."));
    await ensureAccountSchema();
    const wallet = await verifyLogin({
      message: body.message,
      signature: body.signature as `0x${string}`,
      expectedDomain: appUrl().host,
      consumeNonce: consumeLoginNonce,
      client: xLayerPublicClient()
    });
    if (!wallet) throw new HttpError(401, "That sign-in message or signature is not valid. Request a new message and sign it again.");
    await ensureUser(wallet);
    const { token, expiresAt } = await createSession(wallet);
    return Response.json({ wallet }, { headers: { "Set-Cookie": sessionCookie(token, expiresAt) } });
  } catch (error) {
    return errorResponse(error);
  }
}
