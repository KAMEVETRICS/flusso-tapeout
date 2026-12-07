import { ensureAccountSchema } from "./accounts/schema";
import { getDatabase } from "./db";
import { HttpError } from "./http";

export type QuotaLimits = { perActor: number; total: number };

// Daily limits for features that spend model money with no payment behind them. Sign-in is free and
// unlimited, so a per-wallet limit alone bounds nothing: every feature also has a daily total.
export const QUOTAS = {
  rulesFromEnglish: { perActor: 20, total: 300 },
  verifySources: { perActor: 5, total: 100 },
  // New rule circuits: each costs Flusso BEM and OKB (the actor is the publisher).
  ruleTapeOuts: { perActor: 3, total: 20 }
} satisfies Record<string, QuotaLimits>;

async function bump(name: string, actor: string, day: string): Promise<number> {
  const rows = await getDatabase()`
    INSERT INTO spend_quotas (name, actor, day, used) VALUES (${name}, ${actor}, ${day}, 1)
    ON CONFLICT (name, actor, day) DO UPDATE SET used = spend_quotas.used + 1
    RETURNING used
  ` as Array<{ used: number | string }>;
  return Number(rows[0].used);
}

// Counts one use of a feature for the actor (a wallet) and for everyone, per UTC day, and refuses
// it over either limit. A use refused for the actor does not count toward the total.
export async function takeQuota(name: string, actor: string, limits: QuotaLimits, now: Date = new Date()): Promise<void> {
  await ensureAccountSchema();
  const day = now.toISOString().slice(0, 10);
  if ((await bump(name, actor, day)) > limits.perActor) {
    throw new HttpError(429, "You have reached today's limit for this. It resets at 00:00 UTC.");
  }
  if ((await bump(name, "*", day)) > limits.total) {
    throw new HttpError(429, "Today's limit for everyone has been reached. It resets at 00:00 UTC.");
  }
}
