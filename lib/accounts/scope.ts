// What one workspace's campaigns may learn from: its own brand memory, agent memory and campaign
// history only, even when another workspace publishes for the same brand.
export function scopeKey(workspaceId: string, domain: string): string {
  return workspaceId + ":" + domain;
}
