import assert from "node:assert/strict";
import test from "node:test";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { CIRCUITS_ABI } from "../lib/chain/abis.ts";
import { ensureSiteOpen, onboardPublisher } from "../lib/chain/onboard.ts";
import { PRESETS } from "../lib/circuit/rule.ts";

const OPERATOR = "0x00000000000000000000000000000000000000f0";
const AUTHORITY = "0x00000000000000000000000000000000000000a1";
const PROCESSOR = "0x0000000000000000000000000000000000000c1c";
const FACTORY = "0x0000000000000000000000000000000000000fac";
const TRANSISTORS = "0x0000000000000000000000000000000000000777";
const KEEPER = "0x000000000000000000000000000000000000beef";
const CONTAINER = "0x0000000000000000000000000000000000000cc0";
const cfg = { processor: PROCESSOR, factory: FACTORY };

// A fake chain behind a fake Operator: enough of TapeOut, the factory and a keeper to onboard a publisher.
function fakeChain({ failOnce = new Set(), bem = 10n ** 8n } = {}) {
  const chain = { sends: [], nextCircuitId: 7n, deployed: new Set(), owners: new Map(), bemAllowance: 0n, bem, balances: new Map([[0n, 0n], [1n, 0n]]), opened: false, live: new Set() };
  const op = {
    address: OPERATOR,
    async read({ functionName, args = [] }) {
      switch (functionName) {
        case "predict": return KEEPER;
        case "authority": if (!chain.deployed.has(KEEPER)) throw new Error("no code"); return AUTHORITY;
        case "operator": return OPERATOR;
        case "processor": return PROCESSOR;
        case "homeCircuitId": return chain.home;
        case "ownerOf": return chain.owners.get(args[0]);
        case "TAPEOUT_FEE": return 1300n;
        case "transistors": return TRANSISTORS;
        case "protocolFee": return 1_000_000n;
        case "allowance": return chain.bemAllowance;
        case "balanceOf": return args.length === 2 ? chain.balances.get(args[1]) : chain.bem;
        case "FEE": return 80n;
        case "isOpened": return chain.opened;
        case "container": return CONTAINER;
        case "monthlyFee": return 0n;
        case "isLive": return chain.live.has(args[0]);
        default: throw new Error("unexpected read " + functionName);
      }
    },
    async send(call, label) {
      chain.sends.push(call.functionName);
      if (failOnce.has(call.functionName)) { failOnce.delete(call.functionName); throw new Error(`${label} failed (simulated crash)`); }
      const logs = [];
      switch (call.functionName) {
        case "approve": chain.bemAllowance = call.args[1]; break;
        case "mint": chain.balances.set(call.args[0], chain.balances.get(call.args[0]) + call.args[1]); break;
        case "tapeout": {
          const id = chain.nextCircuitId++;
          chain.home ??= id;
          chain.owners.set(id, OPERATOR);
          logs.push({ address: PROCESSOR, topics: encodeEventTopics({ abi: CIRCUITS_ABI, eventName: "TapedOut", args: { circuitId: id, author: OPERATOR } }), data: encodeAbiParameters([{ type: "uint32" }, { type: "uint32" }], [60, 4]) });
          break;
        }
        case "deploy": chain.deployed.add(KEEPER); break;
        case "safeTransferFrom": chain.owners.set(call.args[2], call.args[1]); break;
        case "openSite": chain.opened = true; break;
        case "bindName": chain.live.add(call.args[0]); break;
        default: throw new Error("unexpected send " + call.functionName);
      }
      return { hash: "0x" + chain.sends.length.toString(16).padStart(64, "0"), receipt: { status: "success", logs } };
    },
    async logs() { return []; }
  };
  return { chain, op };
}

function memoryStore() {
  const rows = new Map();
  let lock = Promise.resolve();
  return {
    rows,
    async get(id) { return rows.get(id) ?? { keeper: null, homeCircuitId: null, ruleCircuitId: null, siteName: null, siteOpen: false }; },
    async update(id, patch) { rows.set(id, { ...(await this.get(id)), ...patch }); },
    withLock(id, fn) { const run = lock.then(fn, fn); lock = run.catch(() => {}); return run; }
  };
}

const PUBLISHER = { id: "pub-1", limits: PRESETS.strict, authority: AUTHORITY };

test("onboarding tapes out, deploys and transfers once", async () => {
  const { chain, op } = fakeChain();
  const store = memoryStore();
  const result = await onboardPublisher(op, cfg, PUBLISHER, store);
  assert.deepEqual(result, { keeper: KEEPER, homeCircuitId: 7n });
  assert.deepEqual(chain.sends, ["approve", "mint", "mint", "tapeout", "deploy", "safeTransferFrom"]);
  assert.equal(chain.owners.get(7n), KEEPER);
  assert.deepEqual(await store.get("pub-1"), { keeper: KEEPER, homeCircuitId: 7n, ruleCircuitId: 7n, siteName: null, siteOpen: false });
});

test("a second run after success sends nothing", async () => {
  const { chain, op } = fakeChain();
  const store = memoryStore();
  await onboardPublisher(op, cfg, PUBLISHER, store);
  const before = chain.sends.length;
  await onboardPublisher(op, cfg, PUBLISHER, store);
  assert.equal(chain.sends.length, before);
});

test("resumes after a crash between deploy and transfer", async () => {
  const { chain, op } = fakeChain({ failOnce: new Set(["safeTransferFrom"]) });
  const store = memoryStore();
  await assert.rejects(onboardPublisher(op, cfg, PUBLISHER, store), /simulated crash/);
  await onboardPublisher(op, cfg, PUBLISHER, store);
  assert.equal(chain.sends.filter((s) => s === "deploy").length, 1);
  assert.equal(chain.sends.filter((s) => s === "tapeout").length, 1);
  assert.equal(chain.owners.get(7n), KEEPER);
});

test("concurrent onboarding creates one keeper", async () => {
  const { chain, op } = fakeChain();
  const store = memoryStore();
  await Promise.all([onboardPublisher(op, cfg, PUBLISHER, store), onboardPublisher(op, cfg, PUBLISHER, store)]);
  assert.equal(chain.sends.filter((s) => s === "deploy").length, 1);
  assert.equal(chain.sends.filter((s) => s === "tapeout").length, 1);
});

test("a keeper at the predicted address with other settings is refused", async () => {
  const { chain, op } = fakeChain();
  chain.deployed.add(KEEPER); // someone else's keeper already there
  const store = memoryStore();
  const otherAuthority = { ...PUBLISHER, authority: "0x00000000000000000000000000000000000000b2" };
  await assert.rejects(onboardPublisher(op, cfg, otherAuthority, store), /does not match/);
  assert.equal(chain.sends.includes("safeTransferFrom"), false);
});

test("onboarding stops before spending when the operator lacks BEM", async () => {
  const { chain, op } = fakeChain({ bem: 1n });
  await assert.rejects(onboardPublisher(op, cfg, PUBLISHER, memoryStore()), /BEM/);
  assert.deepEqual(chain.sends, []);
});

test("the site URL is https://<home>-2-<n>.tapekit.org", async () => {
  const { chain, op } = fakeChain();
  const store = memoryStore();
  await onboardPublisher(op, cfg, PUBLISHER, store);
  const site = await ensureSiteOpen(op, { processor: PROCESSOR, processorNumber: 454n }, "pub-1", store);
  assert.deepEqual(site, { siteName: "7.2.454.tape", baseUrl: "https://7-2-454.tapekit.org" });
  assert.ok(chain.sends.includes("openSite") && chain.sends.includes("bindName"));
  const again = chain.sends.length;
  await ensureSiteOpen(op, { processor: PROCESSOR, processorNumber: 454n }, "pub-1", store);
  assert.equal(chain.sends.length, again, "opening an open site sends nothing");
});
