import { NextResponse } from "next/server";
import { requireCampaignAccess } from "@/lib/campaign-access";
import { getCampaign } from "@/lib/campaign-store";
import { errorResponse } from "@/lib/http";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    await requireCampaignAccess(request, id, "read");
    const campaign = await getCampaign(id);
    if (!campaign) return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    return NextResponse.json(campaign);
  } catch (error) {
    return errorResponse(error, "Unable to load campaign. Try again.");
  }
}
