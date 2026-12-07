// Refunds (spec §6.10): on HOLD, or when publishing fails for 24 hours, the fee goes back to the wallet
// that paid it, from the operator wallet's USD₮0 float. A refund is sent at most once.
import { formatUnits, type Hash } from "viem";
import { logActivity } from "../accounts/store";
import { ERC20_ABI } from "../chain/abis";
import type { Operator } from "../chain/operator";
import { XLAYER } from "../chain/xlayer";
import { getDatabase } from "../db";
import { HttpError } from "../http";
import { requireOrder } from "./orders";
import { USDT_DECIMALS } from "./pricing";

const SENDING = "sending";

export async function refundOrder(op: Operator, orderId: string): Promise<Hash> {
  const order = await requireOrder(orderId);
  if (order.refundTx?.startsWith("0x")) return order.refundTx as Hash;
  if (order.refundTx) {
    // Marked but never recorded: the worker stopped mid-refund. Sending again could pay twice.
    throw new Error(`the refund of ${orderId} was started but not recorded; check the operator wallet's transfers to ${order.payer} before retrying`);
  }
  if (!order.payer) throw new HttpError(409, "This campaign has no payment to refund.");

  // Checked before marking, so a short float leaves the refund to run again once topped up.
  const float = await op.read<bigint>({ address: XLAYER.usdt, abi: ERC20_ABI, functionName: "balanceOf", args: [op.address] });
  if (float < order.feeAtomic) throw new Error(`the operator's USD₮0 float (${formatUnits(float, USDT_DECIMALS)}) is below the refund of ${formatUnits(order.feeAtomic, USDT_DECIMALS)}; top it up, then retry`);

  // Everything that can fail before a transaction exists (simulation, the daily cap, too little OKB
  // for gas) runs before the refund is marked, so such a failure leaves it to run again.
  const prepared = await op.prepare({ address: XLAYER.usdt, abi: ERC20_ABI, functionName: "transfer", args: [order.payer, order.feeAtomic] }, `refund campaign ${orderId}`);
  const sql = getDatabase();
  const marked = await sql`UPDATE campaign_orders SET refund_tx = ${SENDING}, updated_at = now() WHERE id = ${orderId} AND refund_tx IS NULL RETURNING id` as unknown[];
  if (!marked.length) throw new HttpError(409, "This campaign's refund is already being sent.");
  const { hash } = await op.broadcast(prepared);
  await sql`UPDATE campaign_orders SET refund_tx = ${hash}, status = 'refunded', updated_at = now() WHERE id = ${orderId}`;
  await logActivity(order.workspaceId, "flusso", "campaign_refunded", { orderId, payer: order.payer, txHash: hash, usdt: formatUnits(order.feeAtomic, USDT_DECIMALS) });
  return hash;
}
