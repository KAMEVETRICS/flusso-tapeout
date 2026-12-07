// Putting a publisher on-chain, the first time one of its campaigns is paid for:
// tape out its rule as the home circuit, deploy its SiteKeeper, and move the circuit into the keeper.
// Later, at its first PUBLISH, open the circuit's container (its site) and bind the site's name.
// Every step checks the store and the chain first, so a crash at any point can simply be re-run.
import { formatUnits, maxUint256, parseEventLogs, type Address } from "viem";
import { buildRuleNetlist, type RuleLimits } from "../circuit/rule";
import { toHex } from "../circuit/netlist";
import { BINDING_ABI, CIRCUITS_ABI, ERC20_ABI, OPENER_ABI, SITE_KEEPER_ABI, SITE_KEEPER_FACTORY_ABI, TRANSISTORS_ABI } from "./abis";
import type { Operator } from "./operator";
import { XLAYER } from "./xlayer";

export type PublisherChainState = { keeper: Address | null; homeCircuitId: bigint | null; ruleCircuitId: bigint | null; siteName: string | null; siteOpen: boolean };

export type PublisherChainStore = {
  get(publisherId: string): Promise<PublisherChainState>;
  update(publisherId: string, patch: Partial<PublisherChainState>): Promise<void>;
  // Runs fn while holding this publisher's lock (in the database: pg_advisory_xact_lock(hashtext(id))).
  withLock<T>(publisherId: string, fn: () => Promise<T>): Promise<T>;
};

const SITE_MONTHS = 12n;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// Mints the transistors a rule needs (only the shortfall) and tapes it out as a 9-in / 7-out circuit.
// Mints charge BEM (transferFrom), so the BEM balance is checked before anything is sent.
export async function tapeOutRule(op: Operator, processor: Address, limits: RuleLimits): Promise<bigint> {
  const { netlist, nNand, nLatch } = buildRuleNetlist(limits);
  const transistors = await op.read<Address>({ address: processor, abi: CIRCUITS_ABI, functionName: "transistors" });
  const [haveNand, haveLatch, mintFee] = await Promise.all([
    op.read<bigint>({ address: transistors, abi: TRANSISTORS_ABI, functionName: "balanceOf", args: [op.address, 0n] }),
    op.read<bigint>({ address: transistors, abi: TRANSISTORS_ABI, functionName: "balanceOf", args: [op.address, 1n] }),
    op.read<bigint>({ address: transistors, abi: TRANSISTORS_ABI, functionName: "protocolFee" })
  ]);
  const mints: Array<[bigint, bigint]> = [];
  if (haveNand < BigInt(nNand)) mints.push([0n, BigInt(nNand) - haveNand]);
  if (haveLatch < BigInt(nLatch)) mints.push([1n, BigInt(nLatch) - haveLatch]);

  if (mints.length) {
    const bemNeeded = mintFee * BigInt(mints.length);
    const bemHeld = await op.read<bigint>({ address: XLAYER.bem, abi: ERC20_ABI, functionName: "balanceOf", args: [op.address] });
    if (bemHeld < bemNeeded) {
      throw new Error(`the operator needs ${formatUnits(bemNeeded, 8)} BEM to mint transistors for this rule; it holds ${formatUnits(bemHeld, 8)} BEM`);
    }
    const allowance = await op.read<bigint>({ address: XLAYER.bem, abi: ERC20_ABI, functionName: "allowance", args: [op.address, transistors] });
    if (allowance < bemNeeded) {
      await op.send({ address: XLAYER.bem, abi: ERC20_ABI, functionName: "approve", args: [transistors, maxUint256] }, "approve BEM for transistor mints");
    }
    for (const [id, amount] of mints) {
      await op.send({ address: transistors, abi: TRANSISTORS_ABI, functionName: "mint", args: [id, amount] }, `mint ${amount} ${id === 0n ? "NAND" : "LATCH"}`);
    }
  }

  const fee = await op.read<bigint>({ address: processor, abi: CIRCUITS_ABI, functionName: "TAPEOUT_FEE" });
  const { receipt } = await op.send({ address: processor, abi: CIRCUITS_ABI, functionName: "tapeout", args: [toHex(netlist), 9, 7], value: fee }, "tape out rule");
  const [event] = parseEventLogs({ abi: CIRCUITS_ABI, logs: receipt.logs, eventName: "TapedOut" });
  if (!event) throw new Error("tapeout succeeded but emitted no TapedOut event");
  return event.args.circuitId;
}

async function keeperSettings(op: Operator, keeper: Address) {
  try {
    const read = <T>(functionName: string) => op.read<T>({ address: keeper, abi: SITE_KEEPER_ABI, functionName });
    const [authority, operator, processor, homeCircuitId] = await Promise.all([read<Address>("authority"), read<Address>("operator"), read<Address>("processor"), read<bigint>("homeCircuitId")]);
    return { authority, operator, processor, homeCircuitId };
  } catch {
    return null; // no keeper deployed at this address yet
  }
}

export async function onboardPublisher(
  op: Operator,
  cfg: { processor: Address; factory: Address },
  publisher: { id: string; limits: RuleLimits; authority: Address },
  store: PublisherChainStore
): Promise<{ keeper: Address; homeCircuitId: bigint }> {
  return store.withLock(publisher.id, async () => {
    const state = await store.get(publisher.id);

    // 1. The home circuit (also the first rule).
    let home = state.homeCircuitId;
    if (home === null) {
      home = await tapeOutRule(op, cfg.processor, publisher.limits);
      await store.update(publisher.id, { homeCircuitId: home, ruleCircuitId: home });
    }

    // 2. The keeper, at the address the factory predicts for exactly these settings.
    const keeper = await op.read<Address>({ address: cfg.factory, abi: SITE_KEEPER_FACTORY_ABI, functionName: "predict", args: [cfg.processor, home, publisher.authority, op.address] });
    const existing = await keeperSettings(op, keeper);
    if (!existing) {
      await op.send({ address: cfg.factory, abi: SITE_KEEPER_FACTORY_ABI, functionName: "deploy", args: [cfg.processor, home, publisher.authority, op.address] }, "deploy keeper");
    } else if (!same(existing.authority, publisher.authority) || !same(existing.operator, op.address) || !same(existing.processor, cfg.processor) || existing.homeCircuitId !== home) {
      throw new Error(`the keeper at ${keeper} does not match this publisher's settings; refusing to hand it the home circuit`);
    }
    if (!state.keeper || !same(state.keeper, keeper)) await store.update(publisher.id, { keeper });

    // 3. The home circuit NFT moves into the keeper.
    const owner = await op.read<Address>({ address: cfg.processor, abi: CIRCUITS_ABI, functionName: "ownerOf", args: [home] });
    if (!same(owner, keeper)) {
      if (!same(owner, op.address)) throw new Error(`home circuit ${home} is owned by ${owner}, not by the operator or the keeper`);
      await op.send({ address: cfg.processor, abi: CIRCUITS_ABI, functionName: "safeTransferFrom", args: [op.address, keeper, home] }, "move home circuit into keeper");
    }
    return { keeper, homeCircuitId: home };
  });
}

export async function ensureSiteOpen(
  op: Operator,
  cfg: { processor: Address; processorNumber: bigint },
  publisherId: string,
  store: PublisherChainStore
): Promise<{ siteName: string; baseUrl: string }> {
  return store.withLock(publisherId, async () => {
    const state = await store.get(publisherId);
    if (!state.keeper || state.homeCircuitId === null) throw new Error(`publisher ${publisherId} is not onboarded`);
    const home = state.homeCircuitId;
    const siteName = `${home}.2.${cfg.processorNumber}.tape`;
    const baseUrl = `https://${home}-2-${cfg.processorNumber}.tapekit.org`;
    if (state.siteOpen && state.siteName === siteName) return { siteName, baseUrl };

    const opened = await op.read<boolean>({ address: XLAYER.opener, abi: OPENER_ABI, functionName: "isOpened", args: [cfg.processor, home] });
    if (!opened) {
      const fee = await op.read<bigint>({ address: XLAYER.opener, abi: OPENER_ABI, functionName: "FEE" });
      await op.send({ address: state.keeper, abi: SITE_KEEPER_ABI, functionName: "openSite", value: fee }, "open site");
    }
    const container = await op.read<Address>({ address: state.keeper, abi: SITE_KEEPER_ABI, functionName: "container" });
    const live = await op.read<boolean>({ address: XLAYER.binding, abi: BINDING_ABI, functionName: "isLive", args: [siteName, container] });
    if (!live) {
      const monthly = await op.read<bigint>({ address: XLAYER.binding, abi: BINDING_ABI, functionName: "monthlyFee" });
      await op.send({ address: state.keeper, abi: SITE_KEEPER_ABI, functionName: "bindName", args: [siteName, SITE_MONTHS], value: monthly * SITE_MONTHS }, "bind site name");
    }
    await store.update(publisherId, { siteOpen: true, siteName });
    return { siteName, baseUrl };
  });
}
