import { getDatabase } from "../db";

export async function storeLoginNonce(nonce: string, expiresAt: Date): Promise<void> {
  const sql = getDatabase();
  await sql`INSERT INTO login_nonces (nonce, expires_at) VALUES (${nonce}, ${expiresAt.toISOString()})`;
  await sql`DELETE FROM login_nonces WHERE expires_at < now() - interval '1 day'`;
}

// True once per nonce, and only before it expires.
export async function consumeLoginNonce(nonce: string): Promise<boolean> {
  const rows = await getDatabase()`DELETE FROM login_nonces WHERE nonce = ${nonce} AND expires_at > now() RETURNING nonce` as unknown[];
  return rows.length === 1;
}
