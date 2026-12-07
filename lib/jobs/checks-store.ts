// A campaign's circuit checks in Postgres, one row per attempt. Writes are upserts, so a check is
// recorded as soon as it is made and again once its action has run (Task 16's loop does both).
import type { CheckMeasurements, CircuitOutput, Decision } from "../circuit/encoding";
import { N_IN } from "../circuit/encoding";
import { getDatabase } from "../db";
import type { CheckRecord } from "../loop/run-loop";

const toInt = (bits: number[]) => bits.reduce((value, bit, k) => value | ((bit ? 1 : 0) << k), 0);
const toBits = (value: number) => Array.from({ length: N_IN }, (_, k) => (value >> k) & 1);
const json = <T>(value: unknown): T => (typeof value === "string" ? JSON.parse(value) : value) as T;

export async function recordCheck(campaignId: string, record: CheckRecord): Promise<void> {
  const { decision, ...flags } = record.output;
  await getDatabase()`
    INSERT INTO campaign_checks (campaign_id, attempt, measurements, input_bits, decision, flags, tx_hash, action)
    VALUES (${campaignId}, ${record.attempt}, ${JSON.stringify(record.measurements)}::jsonb, ${toInt(record.inputBits)}, ${decision}, ${JSON.stringify(flags)}::jsonb, ${record.txHash}, ${record.action})
    ON CONFLICT (campaign_id, attempt) DO UPDATE SET
      measurements = EXCLUDED.measurements,
      input_bits = EXCLUDED.input_bits,
      decision = EXCLUDED.decision,
      flags = EXCLUDED.flags,
      tx_hash = EXCLUDED.tx_hash,
      action = COALESCE(EXCLUDED.action, campaign_checks.action)
  `;
}

// The receipt's publish time, fixed at the first attempt to publish it: a retry renders the same bytes,
// so an interrupted upload resumes at the chunk the registry reports instead of starting over.
export async function receiptPublishedAt(orderId: string): Promise<Date> {
  const rows = await getDatabase()`
    UPDATE campaign_orders SET receipt_published_at = COALESCE(receipt_published_at, now())
    WHERE id = ${orderId} RETURNING receipt_published_at
  ` as Array<{ receipt_published_at: string | Date }>;
  if (!rows[0]) throw new Error(`order ${orderId} not found`);
  return new Date(rows[0].receipt_published_at);
}

export async function loadChecks(campaignId: string): Promise<CheckRecord[]> {
  const rows = await getDatabase()`
    SELECT attempt, measurements, input_bits, decision, flags, tx_hash, action FROM campaign_checks WHERE campaign_id = ${campaignId} ORDER BY attempt
  ` as Array<{ attempt: number; measurements: unknown; input_bits: number; decision: Decision; flags: unknown; tx_hash: string; action: string | null }>;
  return rows.map((row) => ({
    attempt: Number(row.attempt),
    measurements: json<CheckMeasurements>(row.measurements),
    inputBits: toBits(Number(row.input_bits)),
    output: { decision: row.decision, ...json<Omit<CircuitOutput, "decision">>(row.flags) },
    txHash: row.tx_hash,
    action: row.action
  }));
}
