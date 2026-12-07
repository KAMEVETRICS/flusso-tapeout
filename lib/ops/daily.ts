// The daily operations job (00:10 UTC): keep the operator wallet funded, move customer fees above the
// refund float to cold storage, and flag anything that needs a person. Each check runs even when an
// earlier one fails.
import { formatEther, formatUnits, type Address, type Hash } from "viem";
import { USDT_DECIMALS } from "../payments/pricing";

export type DailyOpsDeps = {
  operator: Address;
  config: { okbMinBalance: bigint; usdtFloat: bigint; coldAddress: Address | null };
  okbBalance(): Promise<bigint>;
  usdtBalance(): Promise<bigint>;
  // Simulated before it is sent (the operator's send always simulates first).
  sendUsdt(to: Address, amount: bigint): Promise<Hash>;
  okbSpentYesterday(): Promise<bigint>;
  // Orders whose refund was marked "sending" but never recorded.
  stuckRefunds(): Promise<string[]>;
  paymentsSettlingOverAnHour(): Promise<number>;
  alert(message: string): Promise<void>;
  log(message: string): void;
};

const usdt = (amount: bigint) => formatUnits(amount, USDT_DECIMALS);

export async function runDailyOps(deps: DailyOpsDeps): Promise<{ swept: bigint }> {
  let swept = 0n;
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      await deps.alert(`Daily ops: the ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  await step("OKB balance check", async () => {
    const balance = await deps.okbBalance();
    deps.log(`operator ${deps.operator} holds ${formatEther(balance)} OKB`);
    if (balance < deps.config.okbMinBalance) {
      await deps.alert(`The operator wallet ${deps.operator} holds ${formatEther(balance)} OKB, below the minimum of ${formatEther(deps.config.okbMinBalance)} OKB. Top it up: checks, receipts and refunds need gas.`);
    }
  });

  await step("USD₮0 sweep", async () => {
    const balance = await deps.usdtBalance();
    if (!deps.config.coldAddress) {
      deps.log(`no sweep: COLD_ADDRESS is not set (holding ${usdt(balance)} USD₮0)`);
      return;
    }
    if (balance <= deps.config.usdtFloat) {
      deps.log(`no sweep: ${usdt(balance)} USD₮0 is within the ${usdt(deps.config.usdtFloat)} USD₮0 refund float`);
      return;
    }
    const amount = balance - deps.config.usdtFloat;
    const hash = await deps.sendUsdt(deps.config.coldAddress, amount);
    swept = amount;
    deps.log(`swept ${usdt(amount)} USD₮0 to ${deps.config.coldAddress} in ${hash}; ${usdt(deps.config.usdtFloat)} USD₮0 stays for refunds`);
  });

  await step("stuck order check", async () => {
    for (const orderId of await deps.stuckRefunds()) {
      await deps.alert(`The refund of order ${orderId} was started but never recorded. Check the operator wallet's USD₮0 transfers before retrying it.`);
    }
    const settling = await deps.paymentsSettlingOverAnHour();
    if (settling) await deps.alert(`${settling} payments have been settling for over an hour.`);
  });

  await step("OKB spend report", async () => {
    deps.log(`OKB spent yesterday: ${formatEther(await deps.okbSpentYesterday())} OKB`);
  });

  return { swept };
}
