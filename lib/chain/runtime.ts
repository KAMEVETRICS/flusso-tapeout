// The production operator and chain settings, from the environment. OPERATOR_PRIVATE_KEY lives only in
// /etc/flusso/flusso.env (production) or .env.local (development); it is never logged. The operator's
// OKB spending (value plus gas) is capped per UTC day at OKB_DAILY_CAP, tracked in okb_spend.
import process from "node:process";
import { getAddress, parseEther, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getDatabase } from "../db";
import { createOperator, type Operator } from "./operator";
import { createSendLock } from "./send-lock";
import { createSpendGuard } from "./spend-guard";
import { XLAYER } from "./xlayer";

const DEFAULT_DAILY_CAP = "0.5";
let operator: Operator | null = null;

export async function okbSpentToday(): Promise<bigint> {
  const rows = await getDatabase()`SELECT wei FROM okb_spend WHERE day = (now() AT TIME ZONE 'utc')::date` as Array<{ wei: string | number }>;
  return rows[0] ? BigInt(String(rows[0].wei)) : 0n;
}

export async function addOkbSpend(wei: bigint): Promise<void> {
  await getDatabase()`
    INSERT INTO okb_spend (day, wei) VALUES ((now() AT TIME ZONE 'utc')::date, ${wei.toString()})
    ON CONFLICT (day) DO UPDATE SET wei = okb_spend.wei + EXCLUDED.wei
  `;
}

const bigintsAsText = (_key: string, value: unknown) => (typeof value === "bigint" ? value.toString() : value);

export function operatorFromEnv(): Operator {
  if (operator) return operator;
  const privateKey = process.env.OPERATOR_PRIVATE_KEY?.trim();
  if (!privateKey || !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error("OPERATOR_PRIVATE_KEY is missing or is not a 32-byte hex key.");
  }
  operator = createOperator({
    privateKey: privateKey as Hex,
    rpcUrl: XLAYER.rpcUrl,
    // The web app, the worker and the ops job share this wallet: one sender at a time, one nonce each.
    sendLock: createSendLock(privateKeyToAccount(privateKey as Hex).address),
    spend: createSpendGuard({ capWei: parseEther(process.env.OKB_DAILY_CAP?.trim() || DEFAULT_DAILY_CAP), spentToday: okbSpentToday, add: addOkbSpend }),
    log: (event) => console.log(JSON.stringify({ chain: event }, bigintsAsText))
  });
  return operator;
}

// Written by scripts/chain-setup.ts.
export function chainConfig(): { processor: Address; processorNumber: bigint; factory: Address } {
  const processor = process.env.FLUSSO_PROCESSOR?.trim();
  const processorNumber = process.env.FLUSSO_PROCESSOR_NUMBER?.trim();
  const factory = process.env.KEEPER_FACTORY?.trim();
  if (!processor || !processorNumber || !factory) {
    throw new Error("FLUSSO_PROCESSOR, FLUSSO_PROCESSOR_NUMBER and KEEPER_FACTORY must be set (run scripts/chain-setup.ts).");
  }
  return { processor: getAddress(processor), processorNumber: BigInt(processorNumber), factory: getAddress(factory) };
}
