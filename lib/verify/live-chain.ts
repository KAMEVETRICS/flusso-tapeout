// The verify view's reads on X Layer, through the public RPC. Read-only: nothing here signs or spends.
import { parseEventLogs, type Address, type Hash, type Hex } from "viem";
import { CIRCUITS_ABI, REGISTRY_ABI, SITE_KEEPER_ABI } from "../chain/abis";
import { campaignIdToBytes16 } from "../chain/ids";
import { LOG_CHUNK_BLOCKS, XLAYER, xLayerPublicClient } from "../chain/xlayer";
import type { VerifyChain } from "./verify-receipt";

// How far past a receipt's last check to look for its seal when Flusso has no record of it: Flusso
// seals right after the PUBLISH check, so 2,000 blocks (20 log requests) is ample.
const SEAL_SEARCH_BLOCKS = 2_000n;

export function liveVerifyChain(): VerifyChain {
  const client = xLayerPublicClient();
  return {
    async fileSha256(path, keeper) {
      const container = await client.readContract({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "container" }) as Address;
      const [, , sha256Hash] = await client.readContract({ address: XLAYER.registry, abi: REGISTRY_ABI, functionName: "fileInfo", args: [container, path] });
      return sha256Hash;
    },
    async step(processor, rule, input, state) {
      const [newState, output] = await client.readContract({ address: processor, abi: CIRCUITS_ABI, functionName: "step", args: [rule, state, input] });
      return { output, state: newState };
    },
    netlist: (processor, rule) => client.readContract({ address: processor, abi: CIRCUITS_ABI, functionName: "netlist", args: [rule] }),
    async checkedEvents(keeper, campaignId, txHashes) {
      const id = campaignIdToBytes16(campaignId).toLowerCase();
      const events: Array<{ attempt: number; rule: bigint; data: Hex; output: Hex; txHash: string; sender: Address }> = [];
      for (const hash of new Set(txHashes)) {
        const receipt = await client.getTransactionReceipt({ hash: hash as Hash });
        const logs = receipt.logs.filter((log) => log.address.toLowerCase() === keeper.toLowerCase());
        for (const event of parseEventLogs({ abi: SITE_KEEPER_ABI, logs, eventName: "Checked" })) {
          const args = event.args as { campaignId: Hex; attempt: number | bigint; rule: bigint; data: Hex; output: Hex };
          if (args.campaignId.toLowerCase() === id) events.push({ attempt: Number(args.attempt), rule: BigInt(args.rule), data: args.data, output: args.output, txHash: hash, sender: receipt.from });
        }
      }
      return events;
    },
    async receiptSeal(keeper, campaignId, { sealTx, afterTx }) {
      const id = campaignIdToBytes16(campaignId).toLowerCase();
      const sealIn = async (hash: Hash) => {
        const receipt = await client.getTransactionReceipt({ hash });
        const logs = receipt.logs.filter((log) => log.address.toLowerCase() === keeper.toLowerCase());
        for (const event of parseEventLogs({ abi: SITE_KEEPER_ABI, logs, eventName: "Receipt" })) {
          const args = event.args as { campaignId: Hex; files: readonly string[]; sha256s: readonly Hex[] };
          if (args.campaignId.toLowerCase() === id) return { files: [...args.files], sha256s: [...args.sha256s], sender: receipt.from, txHash: hash };
        }
        return null;
      };
      if (sealTx) return sealIn(sealTx as Hash);
      if (!afterTx) return null;
      // No recorded seal: look in the blocks after the last check, 100 at a time (the public RPC's cap).
      const start = (await client.getTransactionReceipt({ hash: afterTx as Hash })).blockNumber;
      const latest = await client.getBlockNumber();
      const end = start + SEAL_SEARCH_BLOCKS < latest ? start + SEAL_SEARCH_BLOCKS : latest;
      for (let from = start; from <= end; from += LOG_CHUNK_BLOCKS) {
        const to = from + LOG_CHUNK_BLOCKS - 1n < end ? from + LOG_CHUNK_BLOCKS - 1n : end;
        const logs = await client.getContractEvents({ address: keeper, abi: SITE_KEEPER_ABI, eventName: "Receipt", args: { campaignId: id as Hex }, fromBlock: from, toBlock: to });
        if (logs.length) return sealIn(logs[0].transactionHash as Hash);
      }
      return null;
    },
    async keeperInfo(keeper) {
      const [processor, operator] = await Promise.all([
        client.readContract({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "processor" }) as Promise<Address>,
        client.readContract({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "operator" }) as Promise<Address>
      ]);
      return { processor, operator };
    }
  };
}
