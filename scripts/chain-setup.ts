// One-time chain setup: create the Flusso processor on TapeOut (mint price 0) and deploy the
// SiteKeeper implementation and its factory. Skips whatever FLUSSO_PROCESSOR / KEEPER_FACTORY already
// name, and prints the env lines to add. Run with the operator key in the environment:
//   node --env-file-if-exists=.env.local --experimental-strip-types --no-warnings --import ./tests/resolve-ts.mjs scripts/chain-setup.ts
import process from "node:process";
import { pathToFileURL } from "node:url";
import { createPublicClient, createWalletClient, formatUnits, http, parseEventLogs, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { xLayer } from "viem/chains";
import { ERC20_ABI, SITE_KEEPER_BYTECODE, SITE_KEEPER_FACTORY_ABI, SITE_KEEPER_FACTORY_BYTECODE, SITE_KEEPER_ABI, TAPEOUT_FACTORY_ABI } from "../lib/chain/abis";
import { XLAYER } from "../lib/chain/xlayer";

export type ChainSetup = { processor: Address; processorNumber: bigint; implementation: Address | null; factory: Address };

const STORY = "Flusso: each publisher's content rule, taped out as a circuit that decides publish, repair, strip or hold. Receipts live on DeWEB.";

export async function setupChain(deps: {
  publicClient: PublicClient;
  walletClient: WalletClient;
  account: PrivateKeyAccount;
  existing: { processor?: Address; factory?: Address };
  log: (line: string) => void;
}): Promise<ChainSetup> {
  const { publicClient, walletClient, account, log } = deps;
  const wait = async (hash: Hex, label: string) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${label} reverted (${hash})`);
    log(`${label}: ${hash}`);
    return receipt;
  };

  // 1. The Flusso processor. createCPU charges its deployFee in BEM (transferFrom), so approve first.
  let processor = deps.existing.processor;
  let processorNumber: bigint;
  if (processor) {
    const count = await publicClient.readContract({ address: XLAYER.factory, abi: TAPEOUT_FACTORY_ABI, functionName: "cpuCount" });
    processorNumber = -1n;
    for (let i = count - 1n; i >= 0n && processorNumber < 0n; i--) {
      const at = await publicClient.readContract({ address: XLAYER.factory, abi: TAPEOUT_FACTORY_ABI, functionName: "cpuAt", args: [i] });
      if (at.toLowerCase() === processor.toLowerCase()) processorNumber = i;
    }
    if (processorNumber < 0n) throw new Error(`FLUSSO_PROCESSOR ${processor} is not a TapeOut processor`);
  } else {
    const fee = await publicClient.readContract({ address: XLAYER.factory, abi: TAPEOUT_FACTORY_ABI, functionName: "deployFee" });
    const held = await publicClient.readContract({ address: XLAYER.bem, abi: ERC20_ABI, functionName: "balanceOf", args: [account.address] });
    if (held < fee) throw new Error(`creating the processor needs ${formatUnits(fee, 8)} BEM; the operator holds ${formatUnits(held, 8)} BEM`);
    const allowance = await publicClient.readContract({ address: XLAYER.bem, abi: ERC20_ABI, functionName: "allowance", args: [account.address, XLAYER.factory] });
    if (allowance < fee) {
      const { request } = await publicClient.simulateContract({ account, address: XLAYER.bem, abi: ERC20_ABI, functionName: "approve", args: [XLAYER.factory, fee] });
      await wait(await walletClient.writeContract(request), "approve BEM for createCPU");
    }
    const { request } = await publicClient.simulateContract({ account, address: XLAYER.factory, abi: TAPEOUT_FACTORY_ABI, functionName: "createCPU", args: ["Flusso", "FLUSSO", STORY, 10_000_000n, 0n] });
    const receipt = await wait(await walletClient.writeContract(request), "createCPU Flusso");
    const [event] = parseEventLogs({ abi: TAPEOUT_FACTORY_ABI, logs: receipt.logs, eventName: "CPUCreated" });
    if (!event) throw new Error("createCPU emitted no CPUCreated event");
    processor = event.args.circuits;
    processorNumber = (await publicClient.readContract({ address: XLAYER.factory, abi: TAPEOUT_FACTORY_ABI, functionName: "cpuCount" })) - 1n;
  }

  // 2. The SiteKeeper implementation and its factory.
  let factory = deps.existing.factory;
  let implementation: Address | null = null;
  if (!factory) {
    const implHash = await walletClient.deployContract({ account, chain: walletClient.chain, abi: SITE_KEEPER_ABI, bytecode: SITE_KEEPER_BYTECODE });
    implementation = (await wait(implHash, "deploy SiteKeeper implementation")).contractAddress ?? null;
    if (!implementation) throw new Error("SiteKeeper implementation deployment returned no address");
    const factoryHash = await walletClient.deployContract({ account, chain: walletClient.chain, abi: SITE_KEEPER_FACTORY_ABI, bytecode: SITE_KEEPER_FACTORY_BYTECODE, args: [implementation] });
    factory = (await wait(factoryHash, "deploy SiteKeeperFactory")).contractAddress ?? undefined;
    if (!factory) throw new Error("SiteKeeperFactory deployment returned no address");
  }
  return { processor, processorNumber, implementation, factory };
}

async function main() {
  const privateKey = process.env.OPERATOR_PRIVATE_KEY?.trim() as Hex | undefined;
  if (!privateKey) throw new Error("set OPERATOR_PRIVATE_KEY");
  const account = privateKeyToAccount(privateKey);
  const transport = http(XLAYER.rpcUrl);
  const publicClient = createPublicClient({ chain: xLayer, transport });
  const walletClient = createWalletClient({ account, chain: xLayer, transport });
  const result = await setupChain({
    publicClient: publicClient as PublicClient,
    walletClient,
    account,
    existing: { processor: (process.env.FLUSSO_PROCESSOR?.trim() || undefined) as Address | undefined, factory: (process.env.KEEPER_FACTORY?.trim() || undefined) as Address | undefined },
    log: (line) => console.log(line)
  });
  console.log("\nAdd to the environment:");
  console.log(`FLUSSO_PROCESSOR=${result.processor}`);
  console.log(`FLUSSO_PROCESSOR_NUMBER=${result.processorNumber}`);
  console.log(`KEEPER_FACTORY=${result.factory}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
}
