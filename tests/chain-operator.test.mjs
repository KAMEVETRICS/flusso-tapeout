import assert from "node:assert/strict";
import test from "node:test";
import { parseAbi } from "viem";
import { bytes16ToCampaignId, campaignIdToBytes16 } from "../lib/chain/ids.ts";
import { createOperator } from "../lib/chain/operator.ts";
import { SpendCapError, createSpendGuard } from "../lib/chain/spend-guard.ts";

// Hardhat's well-known test account #0 key (public; never used on mainnet).
const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const ABI = parseAbi(["function poke(uint256 x) payable", "function value() view returns (uint256)", "event Poked(uint256 indexed x)"]);
const CALL = { address: "0x00000000000000000000000000000000000000aa", abi: ABI, functionName: "poke", args: [1n], value: 5n };

function fakeClients({ simulateThrows = false, receiptStatus = "success", latestBlock = 1000n, balance = 10n ** 18n, replacedBy = null } = {}) {
  const calls = [];
  const publicClient = {
    async simulateContract(args) { calls.push("simulate"); if (simulateThrows) throw new Error("execution reverted: nope"); return { request: { ...args, simulated: true } }; },
    async estimateContractGas() { calls.push("estimate"); return 21_000n; },
    async getGasPrice() { calls.push("gasPrice"); return 10n; },
    async waitForTransactionReceipt({ hash }) { calls.push("wait"); return { transactionHash: replacedBy ?? hash, status: receiptStatus, gasUsed: 20_000n, effectiveGasPrice: 9n, blockNumber: 7n }; },
    async getBalance() { calls.push("balance"); return balance; },
    async readContract() { calls.push("read"); return 42n; },
    async getBlockNumber() { return latestBlock; },
    async getLogs({ fromBlock, toBlock }) { calls.push(`logs:${fromBlock}-${toBlock}`); return [{ blockNumber: fromBlock }]; }
  };
  const walletClient = { async writeContract(request) { calls.push("write" + (request.nonce === undefined ? "" : ":nonce " + request.nonce)); assert.equal(request.simulated, true, "writes the simulated request"); return "0xhash"; } };
  return { calls, clients: { publicClient, walletClient } };
}

function guard(capWei = 10n ** 18n) {
  const added = [];
  return { added, spend: createSpendGuard({ capWei, spentToday: async () => added.reduce((a, b) => a + b, 0n), add: async (wei) => { added.push(wei); } }) };
}

test("send simulates before writing", async () => {
  const { calls, clients } = fakeClients();
  const op = createOperator({ privateKey: TEST_KEY, rpcUrl: "http://unused", spend: guard().spend, log: () => {}, clients });
  const { hash } = await op.send(CALL, "poke");
  assert.equal(hash, "0xhash");
  assert.ok(calls.indexOf("simulate") < calls.indexOf("write"));
  assert.ok(calls.indexOf("write") < calls.indexOf("wait"));
});

test("send never writes when simulation reverts", async () => {
  const { calls, clients } = fakeClients({ simulateThrows: true });
  const op = createOperator({ privateKey: TEST_KEY, rpcUrl: "http://unused", spend: guard().spend, log: () => {}, clients });
  await assert.rejects(op.send(CALL, "poke"), /reverted/);
  assert.equal(calls.includes("write"), false);
});

test("spend guard refuses over the daily cap", async () => {
  const { calls, clients } = fakeClients();
  const g = guard(1000n); // value 5 + 21,000 gas × 10 wei is far above 1,000 wei
  const op = createOperator({ privateKey: TEST_KEY, rpcUrl: "http://unused", spend: g.spend, log: () => {}, clients });
  await assert.rejects(op.send(CALL, "poke"), SpendCapError);
  assert.equal(calls.includes("write"), false);
  assert.deepEqual(g.added, []);
});

test("send records the actual spend: value + gasUsed × effectiveGasPrice", async () => {
  const { clients } = fakeClients();
  const g = guard();
  const op = createOperator({ privateKey: TEST_KEY, rpcUrl: "http://unused", spend: g.spend, log: () => {}, clients });
  await op.send(CALL, "poke");
  assert.deepEqual(g.added, [5n + 20_000n * 9n]);
});

test("a transaction that reverts on-chain throws, and its gas still counts", async () => {
  const { clients } = fakeClients({ receiptStatus: "reverted" });
  const g = guard();
  const op = createOperator({ privateKey: TEST_KEY, rpcUrl: "http://unused", spend: g.spend, log: () => {}, clients });
  await assert.rejects(op.send(CALL, "poke"), /poke reverted on-chain/);
  assert.equal(g.added.length, 1);
});

test("operator logs never contain the private key", async () => {
  const { clients } = fakeClients();
  const lines = [];
  const op = createOperator({ privateKey: TEST_KEY, rpcUrl: "http://unused", spend: guard().spend, log: (event) => lines.push(JSON.stringify(event, (k, v) => (typeof v === "bigint" ? v.toString() : v))), clients });
  await op.send(CALL, "poke");
  await assert.rejects(op.send({ ...CALL, functionName: "poke" }, "poke-again").then(() => { throw new Error("x"); }));
  const all = lines.join("\n");
  assert.ok(lines.length > 0);
  assert.equal(all.includes(TEST_KEY.slice(2)), false);
  assert.equal(op.address, "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
});

test("logs are read in chunks the RPC accepts", async () => {
  const { calls, clients } = fakeClients({ latestBlock: 250n });
  const op = createOperator({ privateKey: TEST_KEY, rpcUrl: "http://unused", spend: guard().spend, log: () => {}, clients });
  const logs = await op.logs({ address: CALL.address, event: ABI[2], fromBlock: 0n });
  assert.deepEqual(calls.filter((c) => c.startsWith("logs:")), ["logs:0-99", "logs:100-199", "logs:200-250"]);
  assert.equal(logs.length, 3);
});

test("campaignIdToBytes16 round-trips a UUID and rejects other strings", () => {
  const uuid = "8f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b";
  const hex = campaignIdToBytes16(uuid);
  assert.equal(hex, "0x8f3a1c2e4b5d4e6f8a9b0c1d2e3f4a5b");
  assert.equal(bytes16ToCampaignId(hex), uuid);
  assert.equal(campaignIdToBytes16(uuid.toUpperCase()), hex);
  for (const bad of ["", "not-a-uuid", "8f3a1c2e4b5d4e6f8a9b0c1d2e3f4a5b", "8f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5"]) {
    assert.throws(() => campaignIdToBytes16(bad), /UUID/);
  }
});

// A refund is marked "sending" between prepare and broadcast, so everything that can fail before a
// transaction exists (simulation, the daily cap, too little OKB for gas) must fail in prepare.
test("prepare runs every check that can fail before sending, and broadcast sends what it prepared", async () => {
  const { calls, clients } = fakeClients();
  const op = createOperator({ privateKey: TEST_KEY, rpcUrl: "http://unused", spend: guard().spend, log: () => {}, clients });
  const prepared = await op.prepare(CALL, "poke");
  assert.deepEqual([...calls].sort(), ["balance", "estimate", "gasPrice", "simulate"]);
  const { hash } = await op.broadcast(prepared);
  assert.equal(hash, "0xhash");
  assert.deepEqual(calls.slice(4), ["write", "wait"]);
});

test("prepare refuses when the operator holds too little OKB for the value and the gas", async () => {
  const { calls, clients } = fakeClients({ balance: 1000n });
  const op = createOperator({ privateKey: TEST_KEY, rpcUrl: "http://unused", spend: guard().spend, log: () => {}, clients });
  await assert.rejects(op.prepare(CALL, "poke"), /OKB/);
  assert.equal(calls.some((call) => call.startsWith("write")), false);
});

test("a replaced transaction is never reported as sent", async () => {
  const { clients } = fakeClients({ replacedBy: "0xother" });
  const op = createOperator({ privateKey: TEST_KEY, rpcUrl: "http://unused", spend: guard().spend, log: () => {}, clients });
  await assert.rejects(op.send(CALL, "refund"), /replaced/);
});

test("broadcast sends with the nonce the send lock hands out", async () => {
  const { calls, clients } = fakeClients();
  const locked = [];
  const sendLock = async (pendingNonce, send) => { locked.push("lock"); const result = await send(7); locked.push("unlock"); return result; };
  const op = createOperator({ privateKey: TEST_KEY, rpcUrl: "http://unused", spend: guard().spend, log: () => {}, clients, sendLock });
  await op.send(CALL, "poke");
  assert.ok(calls.includes("write:nonce 7"));
  assert.deepEqual(locked, ["lock", "unlock"]);
});
