// One sender at a time for the operator wallet, across the web app, the worker and the ops job, with
// the nonce handed out here. Two processes taking the same pending nonce would replace each other's
// transactions, and the RPC's pending count can lag behind a transaction just sent.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Address } from "viem";
import { ensureAccountSchema } from "../accounts/schema";
import { getDatabase } from "../db";
import type { SendLock } from "./operator";

export function createSendLock(address: Address, options: { leaseMs?: number; waitMs?: number; pollMs?: number } = {}): SendLock {
  // The lease outlives a broadcast by far; it only matters when a process died holding the lock.
  const leaseMs = options.leaseMs ?? 120_000;
  const waitMs = options.waitMs ?? 180_000;
  const pollMs = options.pollMs ?? 250;
  const key = address.toLowerCase();

  return async (pendingNonce, send) => {
    await ensureAccountSchema();
    const sql = getDatabase();
    const token = randomUUID();
    const deadline = Date.now() + waitMs;
    let handedOut: number | null;
    for (;;) {
      const rows = await sql`
        INSERT INTO chain_sender (address, holder, until) VALUES (${key}, ${token}, now() + (${leaseMs}::int * interval '1 millisecond'))
        ON CONFLICT (address) DO UPDATE SET holder = EXCLUDED.holder, until = EXCLUDED.until
        WHERE chain_sender.holder IS NULL OR chain_sender.until < now()
        RETURNING next_nonce
      ` as Array<{ next_nonce: string | number | null }>;
      if (rows.length) {
        handedOut = rows[0].next_nonce == null ? null : Number(rows[0].next_nonce);
        break;
      }
      if (Date.now() > deadline) throw new Error(`another process has held the operator wallet's send lock for over ${Math.round(waitMs / 1000)} seconds`);
      await sleep(pollMs);
    }
    try {
      // The chain's pending count wins when it is ahead: a transaction sent without the lock, or one
      // that went out before its process died.
      const nonce = Math.max(handedOut ?? 0, await pendingNonce());
      const result = await send(nonce);
      await sql`UPDATE chain_sender SET next_nonce = ${nonce + 1}, holder = NULL, until = NULL WHERE address = ${key} AND holder = ${token}`;
      return result;
    } catch (error) {
      await sql`UPDATE chain_sender SET holder = NULL, until = NULL WHERE address = ${key} AND holder = ${token}`;
      throw error;
    }
  };
}
