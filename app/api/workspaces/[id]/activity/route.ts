import { activityGet } from "@/lib/accounts/handlers";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return activityGet(request, (await context.params).id);
}
