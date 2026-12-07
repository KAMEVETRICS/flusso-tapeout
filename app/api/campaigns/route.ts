import { NextResponse } from "next/server";
import { listCampaigns } from "@/lib/campaign-store";
import { sessionWallet } from "@/lib/auth/session";
import { studioGate } from "@/lib/studio";

// The signed-in wallet's studio history; paid campaigns are listed under their workspace.
export async function GET(request: Request) {
  const refused = await studioGate(request);
  if (refused) return refused;
  const wallet = await sessionWallet(request);
  if (!wallet) return NextResponse.json({ campaigns: [] });
  try {
    const campaigns = await listCampaigns(wallet);
    return NextResponse.json({ campaigns });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to load campaign history.";
    return NextResponse.json({ error: message }, { status: 503 });
  }
}
