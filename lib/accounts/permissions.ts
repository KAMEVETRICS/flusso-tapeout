// Workspace roles (spec §6.1): the owner can do everything, an admin everything except managing
// members, and a member can view the workspace and run campaigns.
export const ROLES = ["owner", "admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export const ACTIONS = ["view", "run_campaigns", "manage_publishers", "set_rules", "manage_api_keys", "manage_members"] as const;
export type Action = (typeof ACTIONS)[number];

const MEMBER_ACTIONS = new Set<Action>(["view", "run_campaigns"]);

export function can(role: Role, action: Action): boolean {
  if (role === "owner") return true;
  if (role === "admin") return action !== "manage_members";
  return MEMBER_ACTIONS.has(action);
}

// How a refusal names the action: "Your role (member) cannot manage API keys in this workspace."
export const ACTION_WORDS: Record<Action, string> = {
  view: "view",
  run_campaigns: "run campaigns",
  manage_publishers: "manage publishers",
  set_rules: "change publisher rules",
  manage_api_keys: "manage API keys",
  manage_members: "manage members"
};
