// The order queue in Postgres. A worker leases one due order at a time; the lease expires on its own,
// so an order a crashed worker held is picked up again after LEASE_MINUTES.
import { randomUUID } from "node:crypto";
import { getDatabase } from "../db";
import { requireOrder, type OrderRecord, type OrderStatus } from "../payments/orders";
import { retryDelayMs, WORKING_STATUSES, type ProcessDeps } from "./process-order";

// Generating a campaign and running its checks can take a while.
export const LEASE_MINUTES = 30;

export async function claimNextOrder(): Promise<{ id: string; token: string } | null> {
  const token = randomUUID();
  const rows = await getDatabase()`
    UPDATE campaign_orders SET lease_token = ${token}, lease_until = now() + make_interval(mins => ${LEASE_MINUTES})
    WHERE id = (
      SELECT id FROM campaign_orders
      WHERE status IN (SELECT jsonb_array_elements_text(${JSON.stringify(WORKING_STATUSES)}::jsonb))
        AND (next_attempt_at IS NULL OR next_attempt_at <= now())
        AND (lease_until IS NULL OR lease_until < now())
      ORDER BY next_attempt_at NULLS FIRST, created_at
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  ` as Array<{ id: string }>;
  return rows[0] ? { id: rows[0].id, token } : null;
}

export async function releaseOrder(id: string, token: string): Promise<void> {
  await getDatabase()`UPDATE campaign_orders SET lease_token = NULL, lease_until = NULL WHERE id = ${id} AND lease_token = ${token}`;
}

export const dbOrderStore: ProcessDeps["orders"] = {
  load: requireOrder,
  async setStatus(id: string, status: OrderStatus, patch: Partial<OrderRecord> = {}) {
    const has = (key: keyof OrderRecord) => Object.prototype.hasOwnProperty.call(patch, key);
    await getDatabase()`
      UPDATE campaign_orders SET
        status = ${status},
        receipt_url = CASE WHEN ${has("receiptUrl")} THEN ${patch.receiptUrl ?? null} ELSE receipt_url END,
        refund_tx = CASE WHEN ${has("refundTx")} THEN ${patch.refundTx ?? null} ELSE refund_tx END,
        error = CASE WHEN ${has("error")} THEN ${patch.error ?? null} ELSE error END,
        updated_at = now()
      WHERE id = ${id}
    `;
  },
  async scheduleRetry(id: string, error: string, now: Date) {
    const order = await requireOrder(id);
    const next = new Date(now.getTime() + retryDelayMs(order.attempts));
    await getDatabase()`
      UPDATE campaign_orders SET
        attempts = attempts + 1,
        error = ${error.slice(0, 2000)},
        first_failure_at = COALESCE(first_failure_at, ${now.toISOString()}),
        next_attempt_at = ${next.toISOString()},
        updated_at = now()
      WHERE id = ${id}
    `;
  }
};
