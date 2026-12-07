import { workspacesGet, workspacesPost } from "@/lib/accounts/handlers";

// The signed-in wallet's workspaces, and creating a team.
export async function GET(request: Request) {
  return workspacesGet(request);
}

export async function POST(request: Request) {
  return workspacesPost(request);
}
