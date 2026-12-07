// Browser sessions: a random token in an HttpOnly cookie. Only the token's SHA-256 is stored, so a
// leaked sessions table cannot be used to sign in.
import { createHash, randomBytes } from "node:crypto";
import { getAddress, type Address } from "viem";
import { getDatabase } from "../db";

export const SESSION_COOKIE = "flusso_session";
export const SESSION_DAYS = 30;
const DAY_MS = 86_400_000;

export type SessionStore = {
  insert(tokenHash: string, wallet: string, expiresAt: Date): Promise<void>;
  find(tokenHash: string): Promise<{ wallet: string; expiresAt: Date } | null>;
  remove(tokenHash: string): Promise<void>;
};
export type SessionDeps = { store: SessionStore; now: () => Date };

export const dbSessionStore: SessionStore = {
  async insert(tokenHash, wallet, expiresAt) {
    await getDatabase()`INSERT INTO sessions (token_hash, wallet, expires_at) VALUES (${tokenHash}, ${wallet}, ${expiresAt.toISOString()})`;
  },
  async find(tokenHash) {
    const rows = await getDatabase()`SELECT wallet, expires_at FROM sessions WHERE token_hash = ${tokenHash}` as Array<{ wallet: string; expires_at: string | Date }>;
    return rows[0] ? { wallet: rows[0].wallet, expiresAt: new Date(rows[0].expires_at) } : null;
  },
  async remove(tokenHash) {
    await getDatabase()`DELETE FROM sessions WHERE token_hash = ${tokenHash}`;
  }
};

// For tests and sample mode.
export function memorySessionStore(): SessionStore & { rows: Map<string, { wallet: string; expiresAt: Date }> } {
  const rows = new Map<string, { wallet: string; expiresAt: Date }>();
  return {
    rows,
    async insert(tokenHash, wallet, expiresAt) { rows.set(tokenHash, { wallet, expiresAt }); },
    async find(tokenHash) { return rows.get(tokenHash) ?? null; },
    async remove(tokenHash) { rows.delete(tokenHash); }
  };
}

const defaults: SessionDeps = { store: dbSessionStore, now: () => new Date() };
const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

export async function createSession(wallet: Address | string, deps: SessionDeps = defaults): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(deps.now().getTime() + SESSION_DAYS * DAY_MS);
  await deps.store.insert(hashToken(token), getAddress(wallet).toLowerCase(), expiresAt);
  return { token, expiresAt };
}

function cookieToken(request: Request): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === SESSION_COOKIE) return value.join("=") || null;
  }
  return null;
}

export async function sessionWallet(request: Request, deps: SessionDeps = defaults): Promise<Address | null> {
  const token = cookieToken(request);
  if (!token) return null;
  const session = await deps.store.find(hashToken(token));
  if (!session || session.expiresAt.getTime() <= deps.now().getTime()) return null;
  return getAddress(session.wallet);
}

export async function endSession(request: Request, deps: SessionDeps = defaults): Promise<void> {
  const token = cookieToken(request);
  if (token) await deps.store.remove(hashToken(token));
}

export function sessionCookie(token: string, expiresAt: Date): string {
  const maxAge = Math.max(0, Math.round((expiresAt.getTime() - Date.now()) / 1000));
  return [SESSION_COOKIE + "=" + token, "Path=/", "Max-Age=" + maxAge, "HttpOnly", "Secure", "SameSite=Lax"].join("; ");
}

export function clearedSessionCookie(): string {
  return [SESSION_COOKIE + "=", "Path=/", "Max-Age=0", "HttpOnly", "Secure", "SameSite=Lax"].join("; ");
}
