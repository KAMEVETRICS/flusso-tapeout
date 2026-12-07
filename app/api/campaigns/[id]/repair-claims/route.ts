import { NextResponse } from "next/server";
import {
  getCampaign,
  getCampaignStageArtifacts,
  updateCampaignPack
} from "@/lib/campaign-store";
import { requireCampaignAccess } from "@/lib/campaign-access";
import { errorResponse } from "@/lib/http";
import { createContentGenerationProvider } from "@/lib/provider";

export const maxDuration = 300;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    await requireCampaignAccess(request, id, "change");
    const campaign = await getCampaign(id);
    if (!campaign) {
      return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    }

    const targetClaimIds = new Set(
      campaign.pack.proofReport.claims
        .filter(
          (claim) =>
            claim.resolutionStatus === "unresolved" &&
            (claim.status === "unsupported" || claim.status === "conflict")
        )
        .map((claim) => claim.id)
    );
    if (!targetClaimIds.size) {
      return NextResponse.json({
        pack: campaign.pack,
        stageArtifacts: campaign.stageArtifacts,
        repairedClaims: 0
      });
    }

    const provider = createContentGenerationProvider();
    const pack = await provider.repairUnsupportedClaims(campaign.pack);
    await updateCampaignPack(id, pack);
    const stageArtifacts = await getCampaignStageArtifacts(id);
    const repairedClaims = pack.proofReport.claims.filter(
      (claim) => targetClaimIds.has(claim.id) && claim.resolutionStatus === "repaired"
    ).length;

    return NextResponse.json({ pack, stageArtifacts, repairedClaims });
  } catch (error) {
    return errorResponse(error, "Unable to repair unsupported claims. Try again.");
  }
}