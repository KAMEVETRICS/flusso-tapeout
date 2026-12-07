// Talking to one publisher's SiteKeeper: run a check, read a campaign's on-chain state and its
// history of Checked events (the source of truth when the worker restarts mid-loop).
import { hexToBytes, parseEventLogs, type Address, type Hash, type Log } from "viem";
import { decodeOutputs, N_IN, N_OUT, type CircuitOutput } from "../circuit/encoding";
import { packBits, toHex, unpackBits } from "../circuit/netlist";
import { SITE_KEEPER_ABI } from "./abis";
import { campaignIdToBytes16 } from "./ids";
import type { Operator } from "./operator";

export type CampaignChainStatus = "none" | "checking" | "approved" | "held" | "published";
// sender: who signed the check. The publisher's authority may call check() too; Flusso acts only on its own.
export type ChainCheck = { attempt: number; inputBits: number[]; output: CircuitOutput; txHash: Hash; blockNumber: bigint | null; sender: Address };
// The keeper's current setup: the rule a first check would pin, who may operate it, and whether the
// publisher has taken its circuit back.
export type KeeperConfig = { rule: bigint; operator: Address; withdrawn: boolean };

export type KeeperClient = {
  // The address Flusso sends checks from.
  operator: Address;
  config(): Promise<KeeperConfig>;
  state(campaignId: string): Promise<{ attempts: number; status: CampaignChainStatus }>;
  // Checked events for a campaign from `fromBlock` on (the RPC limits log ranges, so callers pass the
  // block at which the campaign's checks started), in attempt order.
  history(campaignId: string, fromBlock: bigint): Promise<ChainCheck[]>;
  check(campaignId: string, inputBits: number[]): Promise<ChainCheck>;
};

const STATUSES: CampaignChainStatus[] = ["none", "checking", "approved", "held", "published"];
const CHECKED_EVENT = SITE_KEEPER_ABI.find((item) => item.type === "event" && item.name === "Checked");

function toChainCheck(log: Log, sender: Address): ChainCheck {
  const [event] = parseEventLogs({ abi: SITE_KEEPER_ABI, logs: [log], eventName: "Checked" });
  if (!event) throw new Error("not a Checked event");
  return {
    attempt: Number(event.args.attempt),
    inputBits: unpackBits(hexToBytes(event.args.data), N_IN),
    output: decodeOutputs(unpackBits(hexToBytes(event.args.output), N_OUT)),
    txHash: log.transactionHash as Hash,
    blockNumber: log.blockNumber ?? null,
    sender
  };
}

export function createKeeperClient(op: Operator, keeper: Address): KeeperClient {
  const read = <T>(functionName: string) => op.read<T>({ address: keeper, abi: SITE_KEEPER_ABI, functionName });
  return {
    operator: op.address,

    async config() {
      const [rule, operator, withdrawn] = await Promise.all([read<bigint>("rule"), read<Address>("operator"), read<boolean>("withdrawn")]);
      return { rule, operator, withdrawn };
    },

    async state(campaignId) {
      const [attempts, status] = await op.read<readonly [number, number, bigint, `0x${string}`]>({
        address: keeper,
        abi: SITE_KEEPER_ABI,
        functionName: "campaign",
        args: [campaignIdToBytes16(campaignId)]
      });
      return { attempts: Number(attempts), status: STATUSES[Number(status)] ?? "none" };
    },

    async history(campaignId, fromBlock) {
      if (!CHECKED_EVENT) throw new Error("SiteKeeper ABI has no Checked event");
      const logs = await op.logs({ address: keeper, event: CHECKED_EVENT as never, args: { campaignId: campaignIdToBytes16(campaignId) }, fromBlock });
      const checks = await Promise.all(logs.map(async (log) => toChainCheck(log, await op.transactionSender(log.transactionHash as Hash))));
      return checks.sort((a, b) => a.attempt - b.attempt);
    },

    async check(campaignId, inputBits) {
      if (inputBits.length !== N_IN) throw new RangeError(`a check takes ${N_IN} input bits, got ${inputBits.length}`);
      const { receipt } = await op.send(
        { address: keeper, abi: SITE_KEEPER_ABI, functionName: "check", args: [campaignIdToBytes16(campaignId), toHex(packBits(inputBits))] },
        `check campaign ${campaignId}`
      );
      const log = receipt.logs.find((entry) => {
        try { return parseEventLogs({ abi: SITE_KEEPER_ABI, logs: [entry], eventName: "Checked" }).length === 1; } catch { return false; }
      });
      if (!log) throw new Error(`check for ${campaignId} emitted no Checked event`);
      return toChainCheck({ ...log, transactionHash: log.transactionHash ?? receipt.transactionHash, blockNumber: log.blockNumber ?? receipt.blockNumber } as Log, op.address);
    }
  };
}
