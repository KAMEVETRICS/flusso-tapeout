import { getAddress, isAddress } from "viem";
import { generateSiweNonce } from "viem/siwe";
import { z } from "zod";
import { ensureAccountSchema } from "@/lib/accounts/schema";
import { appUrl } from "@/lib/app-url";
import { storeLoginNonce } from "@/lib/auth/nonces";
import { buildLoginMessage, LOGIN_MINUTES } from "@/lib/auth/siwe";
import { errorResponse, readJson } from "@/lib/http";

const BodySchema = z.object({ address: z.string().refine((value) => isAddress(value), "must be a wallet address") });

// Step 1 of sign-in: a one-time nonce and the exact message for the wallet to sign.
export async function POST(request: Request) {
  try {
    const { address } = BodySchema.parse(await readJson(request, "Send a JSON body with your wallet address."));
    await ensureAccountSchema();
    const issuedAt = new Date();
    const nonce = generateSiweNonce();
    await storeLoginNonce(nonce, new Date(issuedAt.getTime() + LOGIN_MINUTES * 60_000));
    const url = appUrl();
    return Response.json({ nonce, message: buildLoginMessage({ address: getAddress(address), nonce, domain: url.host, uri: url.origin, issuedAt }) });
  } catch (error) {
    return errorResponse(error);
  }
}
