import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { encodeAbiParameters, encodeEventTopics, toHex } from "viem";
import { SITE_KEEPER_ABI } from "../lib/chain/abis.ts";
import { createKeeperClient } from "../lib/chain/keeper-client.ts";
import { CHUNK_BYTES, publishIndex, publishReceipt } from "../lib/chain/publish-receipt.ts";
import { KeeperInterferenceError } from "../lib/loop/run-loop.ts";
import { authorityTypedData, relayAuthorityAction } from "../lib/chain/relay.ts";

const KEEPER = "0x000000000000000000000000000000000000beef";
const AUTHORITY = "0x00000000000000000000000000000000000000a1";
const CAMPAIGN = "8f3a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b";
const CAMPAIGN_HEX = "0x8f3a1c2e4b5d4e6f8a9b0c1d2e3f4a5b";
const sha = (bytes) => "0x" + createHash("sha256").update(bytes).digest("hex");
const bytesOf = (n, fill = 120) => new Uint8Array(n).fill(fill);

function checkedLog(attempt, dataHex, outputHex, txHash = "0xtx") {
  return {
    address: KEEPER,
    topics: encodeEventTopics({ abi: SITE_KEEPER_ABI, eventName: "Checked", args: { campaignId: CAMPAIGN_HEX } }),
    data: encodeAbiParameters([{ type: "uint8" }, { type: "uint256" }, { type: "bytes" }, { type: "bytes" }], [attempt, 7n, dataHex, outputHex]),
    transactionHash: txHash,
    blockNumber: 100n + BigInt(attempt)
  };
}

// The keeper's Receipt event for the campaign, sealed in txHash.
function receiptLog(txHash, files = ["index.html"], shas = ["0x" + "11".repeat(32)]) {
  return {
    address: KEEPER,
    topics: encodeEventTopics({ abi: SITE_KEEPER_ABI, eventName: "Receipt", args: { campaignId: CAMPAIGN_HEX } }),
    data: encodeAbiParameters([{ type: "string[]" }, { type: "bytes32[]" }], [files, shas]),
    transactionHash: txHash,
    blockNumber: 120n
  };
}
// Where publishReceipt looks for an earlier seal: the block the campaign's checks started from.
const OPTS = { sealSearchFrom: 90n };

// A fake operator over a fake keeper + registry.
function fakeKeeper({ failOnce = () => false, preset = {} } = {}) {
  const k = { sends: [], files: new Map(Object.entries(preset)), status: 2, attempts: 0, nonce: 3n, logs: [], senders: {}, rule: 7n, operator: "0x00000000000000000000000000000000000000f0", withdrawn: false, logFilters: [] };
  const op = {
    address: "0x00000000000000000000000000000000000000f0",
    async read({ functionName, args = [] }) {
      switch (functionName) {
        case "container": return "0x0000000000000000000000000000000000000cc0";
        case "receiptPath": return `c/${args[0].slice(2)}/${args[1]}`;
        case "fileInfo": { const f = k.files.get(args[1]); return f ? [f.size, "text/html", f.sha, 0, BigInt(f.chunks)] : [0, "", "0x" + "00".repeat(32), 0, 0n]; }
        case "campaign": return [k.attempts, k.status, 7n, "0x00"];
        case "authority": return AUTHORITY;
        case "rule": return k.rule;
        case "operator": return k.operator;
        case "withdrawn": return k.withdrawn;
        case "nonces": assert.equal(args[0], AUTHORITY); return k.nonce;
        default: throw new Error("unexpected read " + functionName);
      }
    },
    async send(call) {
      k.sends.push({ fn: call.functionName, args: call.args });
      if (failOnce(call)) throw new Error("simulated crash");
      const logs = [];
      const a = call.args ?? [];
      switch (call.functionName) {
        case "beginReceipt": { const path = `c/${a[0].slice(2)}/${a[1]}`; k.files.set(path, { sha: a[3], chunks: 1, size: (a[4].length - 2) / 2 }); break; }
        case "appendReceipt": { const f = k.files.get(`c/${a[0].slice(2)}/${a[1]}`); assert.equal(BigInt(f.chunks), a[2], "appends at the next index"); f.chunks++; f.size += (a[3].length - 2) / 2; break; }
        case "finishReceipt": k.status = 4; break;
        case "writeIndex": k.files.set("index.html", { sha: a[1], chunks: 1, size: (a[2].length - 2) / 2 }); break;
        case "appendIndex": { const f = k.files.get("index.html"); f.chunks++; break; }
        case "check": k.attempts++; logs.push(checkedLog(k.attempts, a[1], "0x12", "0xhash" + k.sends.length)); break;
        case "setRuleBySig": case "setOperatorBySig": case "withdrawCircuitBySig": break;
        default: throw new Error("unexpected send " + call.functionName);
      }
      return { hash: "0xhash" + k.sends.length, receipt: { status: "success", logs, blockNumber: 1n } };
    },
    async logs(filter) { k.logFilters.push(filter); return k.logs; },
    async transactionSender(hash) { return k.senders[hash] ?? "0x00000000000000000000000000000000000000f0"; }
  };
  return { k, op };
}

test("splits files into 16,000-byte chunks", async () => {
  // 24,000-byte chunks need ~16.8M gas through the keeper, above the 16,777,216 per-transaction cap.
  assert.equal(CHUNK_BYTES, 16_000);
  const { k, op } = fakeKeeper();
  const page = bytesOf(34_000);
  const { paths, sealTx } = await publishReceipt(op, KEEPER, CAMPAIGN, [{ name: "index.html", contentType: "text/html", bytes: page }], OPTS);
  assert.deepEqual(paths, [`c/${CAMPAIGN_HEX.slice(2)}/index.html`]);
  assert.equal(sealTx, "0xhash4", "the finishReceipt transaction");
  assert.deepEqual(k.sends.map((s) => s.fn), ["beginReceipt", "appendReceipt", "appendReceipt", "finishReceipt"]);
  assert.deepEqual(k.sends.slice(0, 3).map((s) => (s.args.at(-1).length - 2) / 2), [16_000, 16_000, 2_000]);
  assert.equal(k.sends[0].args[3], sha(page));
});

test("publishReceipt resumes after a partial upload", async () => {
  const page = bytesOf(40_000);
  const path = `c/${CAMPAIGN_HEX.slice(2)}/index.html`;
  const { k, op } = fakeKeeper({ preset: { [path]: { sha: sha(page), chunks: 2, size: 32_000 } } });
  await publishReceipt(op, KEEPER, CAMPAIGN, [{ name: "index.html", contentType: "text/html", bytes: page }], OPTS);
  assert.deepEqual(k.sends.map((s) => [s.fn, s.fn === "finishReceipt" ? s.args[1] : s.args[2]]), [["appendReceipt", 2n], ["finishReceipt", ["index.html"]]]);
});

test("a stale partial file with a different hash is restarted from the first chunk", async () => {
  const page = bytesOf(30_000);
  const path = `c/${CAMPAIGN_HEX.slice(2)}/index.html`;
  const { k, op } = fakeKeeper({ preset: { [path]: { sha: sha(bytesOf(10, 1)), chunks: 1, size: 10 } } });
  await publishReceipt(op, KEEPER, CAMPAIGN, [{ name: "index.html", contentType: "text/html", bytes: page }], OPTS);
  assert.deepEqual(k.sends.map((s) => s.fn), ["beginReceipt", "appendReceipt", "finishReceipt"]);
});

test("finishReceipt is sent only after every file is complete", async () => {
  let crashed = false;
  const failOnce = (call) => { if (!crashed && call.functionName === "appendReceipt" && call.args[1] === "data.json") { crashed = true; return true; } return false; };
  const { k, op } = fakeKeeper({ failOnce });
  const files = [{ name: "index.html", contentType: "text/html", bytes: bytesOf(100) }, { name: "data.json", contentType: "application/json", bytes: bytesOf(30_000, 50) }];
  await assert.rejects(publishReceipt(op, KEEPER, CAMPAIGN, files, OPTS), /simulated crash/);
  assert.equal(k.sends.some((s) => s.fn === "finishReceipt"), false);
  await publishReceipt(op, KEEPER, CAMPAIGN, files, OPTS);
  assert.equal(k.sends.filter((s) => s.fn === "finishReceipt").length, 1);
  assert.deepEqual(k.sends.at(-1).args[1], ["index.html", "data.json"]);
});

test("an already published campaign is not finished twice", async () => {
  const page = bytesOf(100);
  const path = `c/${CAMPAIGN_HEX.slice(2)}/index.html`;
  const { k, op } = fakeKeeper({ preset: { [path]: { sha: sha(page), chunks: 1, size: 100 } } });
  k.status = 4;
  k.logs = [checkedLog(1, "0x0000", "0x01", "0xtx1"), receiptLog("0xseal")];
  const { sealTx } = await publishReceipt(op, KEEPER, CAMPAIGN, [{ name: "index.html", contentType: "text/html", bytes: page }], OPTS);
  assert.deepEqual(k.sends, []);
  assert.equal(sealTx, "0xseal", "Flusso's earlier seal");
  assert.equal(k.logFilters[0].fromBlock, 90n);
});

// The publisher may seal a receipt itself (spec 6.7). Flusso must not then link that page as its own.
test("a campaign the publisher sealed itself is interference, not Flusso's receipt", async () => {
  const { k, op } = fakeKeeper();
  k.status = 4;
  k.logs = [receiptLog("0xseal")];
  k.senders["0xseal"] = AUTHORITY;
  await assert.rejects(publishReceipt(op, KEEPER, CAMPAIGN, [{ name: "index.html", contentType: "text/html", bytes: bytesOf(100) }], OPTS), KeeperInterferenceError);
  assert.deepEqual(k.sends, []);
});

test("a published campaign whose seal cannot be found is an error to retry", async () => {
  const { k, op } = fakeKeeper();
  k.status = 4;
  await assert.rejects(publishReceipt(op, KEEPER, CAMPAIGN, [{ name: "index.html", contentType: "text/html", bytes: bytesOf(100) }], OPTS), (error) => !(error instanceof KeeperInterferenceError) && /Receipt event/.test(error.message));
});

test("publishIndex writes index.html and skips an identical one", async () => {
  const { k, op } = fakeKeeper();
  await publishIndex(op, KEEPER, "<p>receipts</p>");
  assert.deepEqual(k.sends.map((s) => s.fn), ["writeIndex"]);
  await publishIndex(op, KEEPER, "<p>receipts</p>");
  assert.equal(k.sends.length, 1);
});

test("check decodes the Checked event's output", async () => {
  const { op } = fakeKeeper();
  const client = createKeeperClient(op, KEEPER);
  const inputBits = [1, 0, 0, 0, 0, 0, 0, 0, 1];
  const result = await client.check(CAMPAIGN, inputBits);
  assert.equal(result.attempt, 1);
  assert.deepEqual(result.inputBits, inputBits);
  assert.deepEqual(result.output, { decision: "REPAIR", failClaims: true, failSources: false, failAgent: false });
  assert.match(result.txHash, /^0xhash/);
});

test("history reads Checked events in attempt order, and state maps the status", async () => {
  const { k, op } = fakeKeeper();
  k.logs = [checkedLog(2, toHex(new Uint8Array([1, 0])), "0x14"), checkedLog(1, toHex(new Uint8Array([1, 0])), "0x12")];
  k.attempts = 2; k.status = 1;
  const client = createKeeperClient(op, KEEPER);
  const history = await client.history(CAMPAIGN, 0n);
  assert.deepEqual(history.map((h) => [h.attempt, h.output.decision]), [[1, "REPAIR"], [2, "STRIP"]]);
  assert.deepEqual(await client.state(CAMPAIGN), { attempts: 2, status: "checking" });
});

test("history says who sent each check, and config reads the keeper's rule, operator and withdrawal", async () => {
  const { k, op } = fakeKeeper();
  k.logs = [checkedLog(1, toHex(new Uint8Array([1, 0])), "0x12", "0xtx1"), checkedLog(2, toHex(new Uint8Array([1, 0])), "0x14", "0xtx2")];
  k.senders = { "0xtx2": AUTHORITY };
  const client = createKeeperClient(op, KEEPER);
  assert.equal(client.operator, op.address);
  const history = await client.history(CAMPAIGN, 0n);
  assert.deepEqual(history.map((check) => [check.attempt, check.sender]), [[1, op.address], [2, AUTHORITY]]);
  assert.equal((await client.check(CAMPAIGN, [1, 0, 0, 0, 0, 0, 0, 0, 1])).sender, op.address);
  k.withdrawn = true;
  assert.deepEqual(await client.config(), { rule: 7n, operator: op.address, withdrawn: true });
});

test("authorityTypedData uses the keeper's current nonce", async () => {
  const { op } = fakeKeeper();
  const typed = await authorityTypedData(op, KEEPER, { kind: "SetRule", circuitId: 9n }, 1_900_000_000n);
  assert.deepEqual(typed.domain, { name: "FlussoSiteKeeper", version: "1", chainId: 196, verifyingContract: KEEPER });
  assert.equal(typed.primaryType, "SetRule");
  assert.deepEqual(typed.message, { circuitId: 9n, nonce: 3n, deadline: 1_900_000_000n });
  const withdraw = await authorityTypedData(op, KEEPER, { kind: "WithdrawCircuit" }, 5n);
  assert.deepEqual(withdraw.message, { nonce: 3n, deadline: 5n });
});

test("relayAuthorityAction calls the matching BySig function", async () => {
  const { k, op } = fakeKeeper();
  await relayAuthorityAction(op, KEEPER, { kind: "SetOperator", operator: AUTHORITY }, 5n, "0xsig");
  assert.deepEqual(k.sends[0], { fn: "setOperatorBySig", args: [AUTHORITY, 5n, "0xsig"] });
});
