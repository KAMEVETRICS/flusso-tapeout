// Who checks and submits a payment. OKX's x402 facilitator in production (docs/integration-notes.md §1);
// a fake for development and tests, never in production; and a plain-transfer fallback for when the
// facilitator cannot be used, which checks a USD₮0 Transfer on chain instead.
import { createHash, createHmac } from "node:crypto";
import process from "node:process";
import { decodeEventLog, getAddress, isAddressEqual, type Address, type Hash, type PublicClient } from "viem";
import { ERC20_ABI } from "../chain/abis";
import { xLayerPublicClient } from "../chain/xlayer";
import type { Env } from "../model-provider";
import { isTransferPayment, X402_VERSION, type PaymentPayload, type PaymentRequirements } from "./x402";

// paidAt: when a plain transfer was mined (the transfer fallback only), so it can be held to its quote.
export type VerifyResult = { isValid: boolean; invalidReason?: string; payer?: Address; paidAt?: Date };
// pending: the facilitator broadcast the payment but could not confirm it yet.
export type SettleResult = { success: boolean; pending?: boolean; txHash?: Hash; errorReason?: string; payer?: Address };
export type Facilitator = {
  kind: "okx" | "fake" | "transfer";
  verify(payment: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResult>;
  settle(payment: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResult>;
};

const OKX_BASE_URL = "https://web3.okx.com";
const OKX_TIMEOUT_MS = 90_000;

// OKX REST auth, as in okx/payments OKXFacilitatorClient: base64(HMAC-SHA256(secret, timestamp + method + path + body)).
export function okxFacilitator(env: Env, fetchImpl: typeof fetch = fetch): Facilitator {
  const key = env.OKX_API_KEY?.trim();
  const secret = env.OKX_SECRET_KEY?.trim();
  const passphrase = env.OKX_PASSPHRASE?.trim();
  if (!key || !secret || !passphrase) throw new Error("OKX_API_KEY, OKX_SECRET_KEY and OKX_PASSPHRASE are required for x402 payments.");

  async function post<T>(path: string, body: object): Promise<T> {
    const text = JSON.stringify(body);
    const timestamp = new Date().toISOString();
    const response = await fetchImpl(OKX_BASE_URL + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "OK-ACCESS-KEY": key as string,
        "OK-ACCESS-SIGN": createHmac("sha256", secret as string).update(timestamp + "POST" + path + text).digest("base64"),
        "OK-ACCESS-TIMESTAMP": timestamp,
        "OK-ACCESS-PASSPHRASE": passphrase as string
      },
      body: text,
      signal: AbortSignal.timeout(OKX_TIMEOUT_MS)
    });
    const wrapped = await response.json().catch(() => null) as { code?: string | number; data?: T; msg?: string } | null;
    if (!response.ok || !wrapped || String(wrapped.code) !== "0" || wrapped.data === undefined) {
      throw new Error(`OKX x402 ${path} failed: ${wrapped?.msg || "HTTP " + response.status}`);
    }
    return wrapped.data;
  }

  return {
    kind: "okx",
    async verify(payment, requirements) {
      const data = await post<{ isValid: boolean; invalidReason?: string; invalidMessage?: string; payer?: string }>(
        "/api/v6/pay/x402/verify",
        { x402Version: X402_VERSION, paymentPayload: payment, paymentRequirements: requirements }
      );
      return { isValid: data.isValid === true, invalidReason: data.invalidReason ?? data.invalidMessage, payer: data.payer ? getAddress(data.payer) : undefined };
    },
    async settle(payment, requirements) {
      // syncSettle: the facilitator waits for the payment to be on chain before answering.
      const data = await post<{ success: boolean; status?: string; errorReason?: string; errorMessage?: string; payer?: string; transaction?: string }>(
        "/api/v6/pay/x402/settle",
        { x402Version: X402_VERSION, paymentPayload: payment, paymentRequirements: requirements, syncSettle: true }
      );
      const txHash = data.transaction ? (data.transaction as Hash) : undefined;
      const confirmed = data.success === true && (data.status ?? "success") === "success";
      return {
        success: confirmed,
        pending: !confirmed && Boolean(txHash) && (data.status === "pending" || data.status === "timeout"),
        txHash,
        errorReason: confirmed ? undefined : data.errorReason ?? data.errorMessage ?? data.status,
        payer: data.payer ? getAddress(data.payer) : undefined
      };
    }
  };
}

// For development and tests: every well-formed payment verifies and settles. Never in production.
export function fakeFacilitator(script: Partial<Pick<Facilitator, "verify" | "settle">> = {}): Facilitator {
  const payerOf = (payment: PaymentPayload) => (isTransferPayment(payment) ? undefined : getAddress(payment.payload.authorization.from));
  return {
    kind: "fake",
    verify: script.verify ?? (async (payment) => ({ isValid: true, payer: payerOf(payment) })),
    settle: script.settle ?? (async (payment) => ({
      success: true,
      pending: false,
      txHash: ("0x" + createHash("sha256").update("fake-settlement:" + JSON.stringify(payment.payload)).digest("hex")) as Hash,
      payer: payerOf(payment)
    }))
  };
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

// The fallback: the payer sent requirements.amount of USD₮0 to payTo in one transaction. The hash is
// claimed once per order (campaign_orders.payment_nonce is unique), so a transfer pays for one campaign.
export function transferFacilitator(client: Pick<PublicClient, "getTransactionReceipt" | "getBlock"> = xLayerPublicClient()): Facilitator {
  async function check(payment: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResult & { txHash?: Hash }> {
    if (!isTransferPayment(payment)) return { isValid: false, invalidReason: "send the transaction hash of a USD₮0 transfer" };
    const txHash = payment.payload.transaction;
    const receipt = await client.getTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") return { isValid: false, invalidReason: "the transfer did not succeed" };
    for (const log of receipt.logs) {
      if (!isAddressEqual(log.address, requirements.asset) || log.topics[0] !== TRANSFER_TOPIC) continue;
      const { args } = decodeEventLog({ abi: ERC20_ABI, eventName: "Transfer", data: log.data, topics: log.topics as [Hash, ...Hash[]] });
      if (isAddressEqual(args.to, requirements.payTo) && args.value === BigInt(requirements.amount)) {
        const block = await client.getBlock({ blockNumber: receipt.blockNumber });
        return { isValid: true, payer: getAddress(args.from), paidAt: new Date(Number(block.timestamp) * 1000), txHash };
      }
    }
    return { isValid: false, invalidReason: "the transaction has no USD₮0 transfer of exactly the fee to Flusso" };
  }
  return {
    kind: "transfer",
    async verify(payment, requirements) {
      const { isValid, invalidReason, payer, paidAt } = await check(payment, requirements);
      return isValid ? { isValid, payer, paidAt } : { isValid, invalidReason };
    },
    async settle(payment, requirements) {
      const result = await check(payment, requirements);
      return result.isValid ? { success: true, pending: false, txHash: result.txHash, payer: result.payer } : { success: false, errorReason: result.invalidReason };
    }
  };
}

// PAYMENTS_MODE: "x402" (default, OKX's facilitator), "transfer" (the fallback) or "fake" (never in production).
export function facilitatorFromEnv(env: Env = process.env): Facilitator {
  const mode = env.PAYMENTS_MODE?.trim().toLowerCase() || "x402";
  if (mode === "x402") return okxFacilitator(env);
  if (mode === "transfer") return transferFacilitator();
  if (mode === "fake") {
    if (env.NODE_ENV === "production") throw new Error("PAYMENTS_MODE=fake is refused in production: fake payments would start real campaigns.");
    return fakeFacilitator();
  }
  throw new Error(`PAYMENTS_MODE must be x402, transfer or fake, not "${mode}".`);
}
