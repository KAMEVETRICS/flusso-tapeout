import { z } from "zod";
import { RuleLimitsSchema } from "@/lib/circuit/rule";
import { errorResponse, readJson } from "@/lib/http";
import { previewLimits } from "@/lib/rules/preview";

// What a set of limits does on a first check, over all 512 inputs. Pure computation: no sign-in.
export async function POST(request: Request) {
  try {
    const { limits } = z.object({ limits: RuleLimitsSchema }).parse(await readJson(request));
    return Response.json(previewLimits(limits));
  } catch (error) {
    return errorResponse(error);
  }
}
