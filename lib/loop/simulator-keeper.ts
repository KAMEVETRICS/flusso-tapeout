// An in-memory SiteKeeper for tests and sample mode. It steps the same rule netlist the chain runs
// and keeps the contract's rules: attempts count from 1, and a campaign that reached PUBLISH or HOLD
// is closed. checkAs and setConfig let tests act as the publisher's authority.
import { createHash } from "node:crypto";
import type { Address, Hash } from "viem";
import type { CampaignChainStatus, ChainCheck, KeeperClient, KeeperConfig } from "../chain/keeper-client";
import { decodeOutputs, N_IN, N_OUT, N_STATE } from "../circuit/encoding";
import { stepNetlist } from "../circuit/netlist";
import { buildRuleNetlist, type RuleLimits } from "../circuit/rule";

// The simulated keeper's operator (Flusso) and the rule circuit its first check would pin.
export const SIMULATED_OPERATOR: Address = "0x00000000000000000000000000000000000f1055";
export const SIMULATED_RULE = 1n;

type SimulatedCampaign = { state: number[]; status: CampaignChainStatus; history: ChainCheck[] };
export type SimulatorKeeper = KeeperClient & {
  checkAs(sender: Address, campaignId: string, inputBits: number[]): Promise<ChainCheck>;
  setConfig(patch: Partial<KeeperConfig>): void;
};

const simulatedHash = (campaignId: string, attempt: number) =>
  ("0x" + createHash("sha256").update("simulated-check:" + campaignId + ":" + attempt).digest("hex")) as Hash;

export function createSimulatorKeeper(limits: RuleLimits): SimulatorKeeper {
  const { netlist } = buildRuleNetlist(limits);
  const campaigns = new Map<string, SimulatedCampaign>();
  let config: KeeperConfig = { rule: SIMULATED_RULE, operator: SIMULATED_OPERATOR, withdrawn: false };
  let block = 0n;
  const campaign = (id: string): SimulatedCampaign => campaigns.get(id) ?? { state: new Array(N_STATE).fill(0), status: "none", history: [] };

  async function checkAs(sender: Address, campaignId: string, inputBits: number[]): Promise<ChainCheck> {
    if (inputBits.length !== N_IN) throw new RangeError(`a check takes ${N_IN} input bits, got ${inputBits.length}`);
    if (config.withdrawn) throw new Error("the circuit was withdrawn from the keeper");
    const current = campaign(campaignId);
    if (current.status === "approved" || current.status === "held" || current.status === "published") {
      throw new Error(`campaign ${campaignId} is closed (${current.status})`);
    }
    const { outputBits, nextStateBits } = stepNetlist(netlist, N_IN, N_OUT, inputBits, current.state);
    const output = decodeOutputs(outputBits);
    block += 1n;
    const attempt = current.history.length + 1;
    const check: ChainCheck = { attempt, inputBits: [...inputBits], output, txHash: simulatedHash(campaignId, attempt), blockNumber: block, sender };
    const status: CampaignChainStatus = output.decision === "PUBLISH" ? "approved" : output.decision === "HOLD" ? "held" : "checking";
    campaigns.set(campaignId, { state: nextStateBits, status, history: [...current.history, check] });
    return check;
  }

  return {
    operator: SIMULATED_OPERATOR,

    async config() {
      return { ...config };
    },

    async state(campaignId) {
      const current = campaign(campaignId);
      return { attempts: current.history.length, status: current.status };
    },

    async history(campaignId, fromBlock) {
      return campaign(campaignId).history.filter((check) => (check.blockNumber ?? 0n) >= fromBlock);
    },

    check: (campaignId, inputBits) => checkAs(SIMULATED_OPERATOR, campaignId, inputBits),
    checkAs,

    setConfig(patch) {
      config = { ...config, ...patch };
    }
  };
}
