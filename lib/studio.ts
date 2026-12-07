import process from "node:process";
import type { Address } from "viem";
import { sessionWallet } from "./auth/session";

type Env = Record<string, string | undefined>;

// The free studio (the interactive generator, document uploads and the
// campaign history kept from the earlier hackathon build) spends model, crawl and image money with
// no payment behind it, so production serves it only when FLUSSO_STUDIO=on. Paid campaigns never
// need it.
export function studioEnabled(env: Env = process.env): boolean {
  const flag = env.FLUSSO_STUDIO?.trim().toLowerCase();
  if (flag === "on") return true;
  if (flag === "off") return false;
  return env.NODE_ENV !== "production";
}

// What a studio route answers while the studio is off. The studio page shows this message, so it
// says what to do instead.
export function studioOff(): Response {
  return Response.json({ error: "The free studio is off here. Sign in with your wallet to run a paid, verified campaign." }, { status: 404 });
}

export const STUDIO_SIGN_IN = "Sign in with your wallet to generate campaigns.";

export type StudioGateDeps = { enabled: () => boolean; session: (request: Request) => Promise<Address | null> };
const defaults: StudioGateDeps = { enabled: () => studioEnabled(), session: sessionWallet };

// Every studio route asks here first. Even where the studio is on, only a signed-in wallet may use it:
// it spends money with no payment behind it. Returns the refusal to send, or null to go on.
export async function studioGate(request: Request, deps: StudioGateDeps = defaults): Promise<Response | null> {
  if (!deps.enabled()) return studioOff();
  if (!(await deps.session(request))) return Response.json({ error: STUDIO_SIGN_IN }, { status: 401 });
  return null;
}
