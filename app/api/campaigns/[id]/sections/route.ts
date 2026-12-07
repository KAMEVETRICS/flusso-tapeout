import { NextResponse } from "next/server";
import { requireCampaignAccess } from "@/lib/campaign-access";
import { getCampaign, searchCampaignSections } from "@/lib/campaign-store";
import { errorResponse } from "@/lib/http";

const MIN_QUERY_CHARS = 2;
const MAX_QUERY_CHARS = 200;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const query = new URL(request.url).searchParams.get("q")?.trim() ?? "";
    if (query.length < MIN_QUERY_CHARS || query.length > MAX_QUERY_CHARS) {
      return NextResponse.json(
        { error: "Search for " + MIN_QUERY_CHARS + " to " + MAX_QUERY_CHARS + " characters." },
        { status: 400 }
      );
    }
    await requireCampaignAccess(request, id, "read");
    const campaign = await getCampaign(id);
    if (!campaign) {
      return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    }

    const results = await searchCampaignSections(id, campaign.pack, query);
    return NextResponse.json({ query, results });
  } catch (error) {
    return errorResponse(error, "Unable to search sources. Try again.");
  }
}
