// Daily operations, run by flusso-ops.timer at 00:10 UTC (lib/ops/daily.ts says what it checks).
//
//   node --experimental-strip-types --no-warnings --import ./tests/resolve-ts.mjs scripts/ops-daily.ts
import process from "node:process";
import { getAddress, parseEther, parseUnits, type Address } from "viem";
import { ensureAccountSchema } from "../lib/accounts/schema";
import { ERC20_ABI } from "../lib/chain/abis";
import { operatorFromEnv } from "../lib/chain/runtime";
import { XLAYER, xLayerPublicClient } from "../lib/chain/xlayer";
import { getDatabase } from "../lib/db";
import { runDailyOps } from "../lib/ops/daily";
import { USDT_DECIMALS } from "../lib/payments/pricing";

async function alert(message: string) {
  console.error("[flusso alert] " + message);
  const url = process.env.ALERT_WEBHOOK_URL?.trim();
  if (!url) return;
  await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Flusso: " + message }), signal: AbortSignal.timeout(10_000) })
    .catch((error: unknown) => console.error("[flusso alert] the webhook did not answer: " + (error instanceof Error ? error.message : String(error))));
}

await ensureAccountSchema();
const op = operatorFromEnv();
const client = xLayerPublicClient();
const sql = getDatabase();
const cold = process.env.COLD_ADDRESS?.trim();

await runDailyOps({
  operator: op.address,
  config: {
    okbMinBalance: parseEther(process.env.OKB_MIN_BALANCE?.trim() || "0.2"),
    usdtFloat: parseUnits(process.env.USDT_FLOAT?.trim() || "200", USDT_DECIMALS),
    coldAddress: cold ? getAddress(cold) : null
  },
  okbBalance: () => client.getBalance({ address: op.address }),
  usdtBalance: () => op.read<bigint>({ address: XLAYER.usdt, abi: ERC20_ABI, functionName: "balanceOf", args: [op.address] }),
  async sendUsdt(to: Address, amount: bigint) {
    const { hash } = await op.send({ address: XLAYER.usdt, abi: ERC20_ABI, functionName: "transfer", args: [to, amount] }, "sweep USD₮0 to cold storage");
    return hash;
  },
  async okbSpentYesterday() {
    const rows = await sql`SELECT wei FROM okb_spend WHERE day = (now() AT TIME ZONE 'utc')::date - 1` as Array<{ wei: string | number }>;
    return rows[0] ? BigInt(String(rows[0].wei)) : 0n;
  },
  async stuckRefunds() {
    const rows = await sql`SELECT id FROM campaign_orders WHERE refund_tx = 'sending' AND updated_at < now() - interval '15 minutes'` as Array<{ id: string }>;
    return rows.map((row) => row.id);
  },
  async paymentsSettlingOverAnHour() {
    const rows = await sql`SELECT count(*)::int AS n FROM campaign_orders WHERE status = 'settling' AND updated_at < now() - interval '1 hour'` as Array<{ n: number }>;
    return Number(rows[0]?.n ?? 0);
  },
  alert,
  log: (message) => console.log("[flusso ops] " + message)
});
