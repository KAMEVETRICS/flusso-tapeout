// The verification loop (spec §6.4): run the correctness checks, measure, make one circuit check on
// the publisher's SiteKeeper, then take the action the circuit decided, until PUBLISH or HOLD. The
// chain is the source of truth: a restarted worker first reconciles with the keeper's history.
import type { KeeperClient } from "../chain/keeper-client";
import { describeInputs, encodeInputs, type CheckMeasurements, type CircuitOutput } from "../circuit/encoding";
import { ruleFailures, type RuleLimits } from "../circuit/rule";
import type { DeliveryPack } from "../schemas";
import type { LoopActions } from "./actions";
import { measureCampaign } from "./measure";

export type CheckRecord = {
  attempt: number;
  measurements: CheckMeasurements;
  inputBits: number[];
  output: CircuitOutput;
  txHash: string;
  // The summary of the REPAIR or STRIP action taken after this check; null until it has run.
  action: string | null;
};
export type LoopOutcome = { result: "approved" | "held"; pack: DeliveryPack; checks: CheckRecord[] };

export class LoopInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoopInvariantError";
  }
}

// The publisher's own wallet acted on its keeper during the campaign: a check Flusso did not send, a
// withdrawn circuit, another operator, or a rule Flusso did not set. Its HOLD or failure is not a
// verdict Flusso reached, so the order stops without an automatic refund and a person decides.
export class KeeperInterferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeeperInterferenceError";
  }
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// Refuses to go on when the keeper is no longer Flusso's to operate. Before a campaign's first check
// (allowedRules given), the rule that check would pin must be one Flusso set for the publisher.
export async function assertKeeperIsFlussos(keeper: KeeperClient, campaignId: string, allowedRules: readonly bigint[] | null): Promise<void> {
  const config = await keeper.config();
  if (config.withdrawn) throw new KeeperInterferenceError(`the publisher withdrew its circuit from the keeper during campaign ${campaignId}`);
  if (!sameAddress(config.operator, keeper.operator)) {
    throw new KeeperInterferenceError(`the keeper's operator is now ${config.operator}, not Flusso's ${keeper.operator} (campaign ${campaignId})`);
  }
  if (allowedRules && !allowedRules.includes(config.rule)) {
    throw new KeeperInterferenceError(`the keeper's rule is circuit ${config.rule}, which Flusso did not set for this publisher (campaign ${campaignId})`);
  }
}

// REPAIR, REPAIR, STRIP, then HOLD: the circuit ends every campaign within four checks.
export const MAX_CHECKS = 4;
const MAX_EXTRA_STRIPS = 2;

export type LoopInput = {
  campaignId: string;
  pack: DeliveryPack;
  staleDays: number;
  recordedChecks: CheckRecord[];
  // The block from which to read the keeper's history: stored with the order before its first check.
  fromBlock: bigint;
  // The rule circuits Flusso set for the publisher (its confirmed rule, and a change in flight): the
  // keeper's rule must be one of them when the first check pins it.
  allowedRules: readonly bigint[];
  // The limits that rule was built from.
  limits: RuleLimits;
};
export type LoopDeps = {
  keeper: KeeperClient;
  correctness: (pack: DeliveryPack) => Promise<DeliveryPack>;
  actions: LoopActions;
  // Upserts by attempt: a check is recorded as soon as it is made, and again with its action's summary.
  recordCheck: (record: CheckRecord) => Promise<void>;
  savePack: (pack: DeliveryPack) => Promise<void>;
  now: () => Date;
};

// The chain's checks, with the database's measurements and actions where it has them. A check the
// database lacks (the worker stopped after making it) is recorded from the chain. Every check must be
// Flusso's own: the history starts at the block stored before Flusso's first check, so a history that
// starts after attempt 1, or a check another wallet sent, is the publisher's doing.
async function reconcile(input: LoopInput, deps: LoopDeps): Promise<CheckRecord[]> {
  const history = await deps.keeper.history(input.campaignId, input.fromBlock);
  const recorded = new Map(input.recordedChecks.map((record) => [record.attempt, record]));
  const checks: CheckRecord[] = [];
  for (const [index, chain] of history.entries()) {
    if (!sameAddress(chain.sender, deps.keeper.operator)) {
      throw new KeeperInterferenceError(`check ${chain.attempt} of ${input.campaignId} was sent by ${chain.sender}, not by Flusso's operator ${deps.keeper.operator}`);
    }
    if (index === 0 && chain.attempt > 1) {
      throw new KeeperInterferenceError(`the keeper has ${chain.attempt - 1} checks of ${input.campaignId} from before block ${input.fromBlock}, which Flusso did not make`);
    }
    if (chain.attempt !== index + 1) {
      throw new LoopInvariantError(`the keeper's history of ${input.campaignId} from block ${input.fromBlock} has attempt ${chain.attempt} where ${index + 1} belongs`);
    }
    const known = recorded.get(chain.attempt);
    if (known) {
      if (known.txHash.toLowerCase() !== chain.txHash.toLowerCase()) {
        throw new LoopInvariantError(`check ${chain.attempt} of ${input.campaignId} is recorded as ${known.txHash}, but the chain has ${chain.txHash}`);
      }
      checks.push(known);
      continue;
    }
    const record: CheckRecord = { attempt: chain.attempt, measurements: describeInputs(chain.inputBits), inputBits: chain.inputBits, output: chain.output, txHash: chain.txHash, action: null };
    await deps.recordCheck(record);
    checks.push(record);
  }
  const missing = input.recordedChecks.filter((record) => record.attempt > history.length);
  if (missing.length) {
    throw new LoopInvariantError(`${missing.length} recorded checks of ${input.campaignId} are not in the keeper's history from block ${input.fromBlock}`);
  }
  return checks;
}

// Runs the decided action, saves its pack, then records its summary on the check.
async function act(pack: DeliveryPack, checks: CheckRecord[], deps: LoopDeps): Promise<DeliveryPack> {
  const index = checks.length - 1;
  const check = checks[index];
  const action = check.output.decision === "REPAIR" ? deps.actions.repair : deps.actions.strip;
  const result = await action(pack, check.output);
  await deps.savePack(result.pack);
  checks[index] = { ...check, action: result.summary };
  await deps.recordCheck(checks[index]);
  return result.pack;
}

// Only one check is left after STRIP, and a post it rewrote can say something new that fails. So while
// the posts still break the publisher's limits, they are stripped again (at most MAX_EXTRA_STRIPS
// times) before that check measures them.
async function stripAgain(original: DeliveryPack, checks: CheckRecord[], input: LoopInput, deps: LoopDeps, measure: (pack: DeliveryPack) => CheckMeasurements): Promise<DeliveryPack> {
  let pack = original;
  const index = checks.length - 1;
  for (let round = 0; checks[index]?.output.decision === "STRIP" && round < MAX_EXTRA_STRIPS; round += 1) {
    const { failClaims, failSources } = ruleFailures(input.limits, measure(pack));
    if (!failClaims && !failSources) return pack;
    const result = await deps.actions.strip(pack, { ...checks[index].output, failClaims, failSources, failAgent: false });
    if (result.pack === pack) return pack;
    pack = await deps.correctness(result.pack);
    await deps.savePack(pack);
    checks[index] = { ...checks[index], action: checks[index].action + " After a recheck: " + result.summary };
    await deps.recordCheck(checks[index]);
  }
  return pack;
}

export async function runVerificationLoop(input: LoopInput, deps: LoopDeps): Promise<LoopOutcome> {
  // The keeper's count is read before its history: a check of Flusso's still being mined can then
  // only make the history longer, never look like a check someone else made.
  const { attempts } = await deps.keeper.state(input.campaignId);
  const checks = await reconcile(input, deps);
  if (attempts > checks.length) {
    throw new KeeperInterferenceError(`the keeper has ${attempts} checks of ${input.campaignId}, but Flusso made ${checks.length} since block ${input.fromBlock}`);
  }
  // Every check is Flusso's, so the last one decides where the campaign stands.
  const decided = checks.at(-1)?.output.decision;
  if (decided === "PUBLISH") return { result: "approved", pack: input.pack, checks };
  if (decided === "HOLD") return { result: "held", pack: input.pack, checks };

  const measure = (current: DeliveryPack) => measureCampaign(current, { now: deps.now(), staleDays: input.staleDays });
  let pack = input.pack;
  const last = checks.at(-1);
  if (last && last.action === null && (last.output.decision === "REPAIR" || last.output.decision === "STRIP")) {
    pack = await act(pack, checks, deps);
  }

  for (;;) {
    if (checks.length >= MAX_CHECKS) {
      throw new LoopInvariantError(`campaign ${input.campaignId} has had ${checks.length} checks without PUBLISH or HOLD`);
    }
    // Save what is measured before the check, so a restart after the check acts on the same content.
    pack = await stripAgain(await deps.correctness(pack), checks, input, deps, measure);
    await deps.savePack(pack);
    const measurements = measure(pack);
    const inputBits = encodeInputs(measurements);
    await assertKeeperIsFlussos(deps.keeper, input.campaignId, checks.length === 0 ? input.allowedRules : null);
    const chain = await deps.keeper.check(input.campaignId, inputBits);
    if (chain.attempt !== checks.length + 1) {
      throw new LoopInvariantError(`the keeper numbered check ${checks.length + 1} of ${input.campaignId} as attempt ${chain.attempt}`);
    }
    const record: CheckRecord = { attempt: chain.attempt, measurements, inputBits, output: chain.output, txHash: chain.txHash, action: null };
    checks.push(record);
    await deps.recordCheck(record);
    if (chain.output.decision === "PUBLISH") return { result: "approved", pack, checks };
    if (chain.output.decision === "HOLD") return { result: "held", pack, checks };
    pack = await act(pack, checks, deps);
  }
}
