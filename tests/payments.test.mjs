/* global console, Response */
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHmac, randomBytes } from "node:crypto";
import { URL } from "node:url";
import process from "node:process";
import { after, before, test } from "node:test";
import { encodeAbiParameters, encodeEventTopics, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { useTestDatabase } from "./helpers/test-database.mjs";

// Hardhat's public test key #3 stands in for the operator wallet, which receives payments.
process.env.OPERATOR_PRIVATE_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";
process.env.PUBLIC_BASE_URL = "https://flusso.example";
const PAY_TO = privateKeyToAccount(process.env.OPERATOR_PRIVATE_KEY).address;
const PAYER = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const USDT = "0x779ded0c9e1022225f8e0630b35a9b54be713736";
const BRIEF = { website: "https://www.allbirds.com", goal: "Grow newsletter signups ahead of a launch", platforms: ["X", "LinkedIn"] };

let database;
let pay;
let users;
let publishers;
before(async () => {
  database = await useTestDatabase();
  await (await import("../lib/accounts/schema.ts")).ensureAccountSchema();
  users = await import("../lib/accounts/users.ts");
  publishers = await import("../lib/publishers/store.ts");
  pay = {
    ...(await import("../lib/payments/pricing.ts")),
    ...(await import("../lib/payments/x402.ts")),
    ...(await import("../lib/payments/facilitator.ts")),
    ...(await import("../lib/payments/orders.ts")),
    ...(await import("../lib/payments/refund.ts"))
  };
});
after(async () => { await database.close(); });

async function quote(brief = BRIEF) {
  const owner = "0x" + randomBytes(20).toString("hex");
  const { workspaceId } = await users.ensureUser(owner);
  const publisher = await publishers.createPublisher(workspaceId, { kind: "brand", name: "Allbirds" });
  const created = await pay.createQuote({ workspaceId, publisherId: publisher.id, subject: "Allbirds", brief, submittedBy: owner, baseUrl: "https://flusso.example" });
  return { ...created, owner, workspaceId };
}
function payment(requirements, overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    x402Version: 2,
    accepted: requirements,
    payload: {
      signature: "0x" + "22".repeat(65),
      authorization: { from: PAYER, to: requirements.payTo, value: requirements.amount, validAfter: String(now - 5), validBefore: String(now + 300), nonce: "0x" + randomBytes(32).toString("hex"), ...overrides }
    }
  };
}
// A facilitator that records calls; each answer can be overridden.
function recordingFacilitator(overrides = {}) {
  const calls = [];
  const base = pay.fakeFacilitator();
  return {
    calls,
    kind: "fake",
    async verify(p, r) { calls.push("verify"); return overrides.verify ? overrides.verify(p, r) : base.verify(p, r); },
    async settle(p, r) { calls.push("settle"); return overrides.settle ? overrides.settle(p, r) : base.settle(p, r); }
  };
}
const orderRow = async (id) => (await database.sql`SELECT status, payer, payment_tx, payment_nonce, refund_tx, error FROM campaign_orders WHERE id = ${id}`)[0];

// The price table itself is tested in tests/delivery-notes.test.mjs.

test("a quote asks for the exact fee in USD₮0 on X Layer, to Flusso's wallet", async () => {
  const { requirements, usdt, orderId } = await quote();
  assert.equal(usdt, "20", "X and LinkedIn at 5 each, and the new publisher's 10 setup");
  assert.deepEqual(requirements, { scheme: "exact", network: "eip155:196", asset: USDT, amount: "20000000", payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { name: "USD₮0", version: "1" } });
  assert.equal((await orderRow(orderId)).status, "quoted");
  const required = pay.paymentRequired({ requirements, orderId, baseUrl: "https://flusso.example", description: "Flusso campaign" });
  assert.deepEqual([required.x402Version, required.accepts, required.resource.url], [2, [requirements], "https://flusso.example/api/campaigns/" + orderId + "/pay"]);
});

test("the setup fee is charged until the publisher's receipt site is open, then never again", async () => {
  const first = await quote();
  assert.deepEqual([first.usdt, first.campaignUsdt, first.setupUsdt], ["20", "10", "10"]);
  const { publisher_id: publisherId } = (await database.sql`SELECT publisher_id FROM campaign_orders WHERE id = ${first.orderId}`)[0];
  await database.sql`UPDATE publishers SET site_open = true WHERE id = ${publisherId}`;
  const later = await pay.createQuote({ workspaceId: first.workspaceId, publisherId, subject: "Allbirds", brief: BRIEF, submittedBy: first.owner, baseUrl: "https://flusso.example" });
  assert.deepEqual([later.usdt, later.campaignUsdt, later.setupUsdt, later.requirements.amount], ["10", "10", "0", "10000000"]);
});

test("PUBLISHER_SETUP_USDT on the server overrides the setup fee, and a bad value is refused", async () => {
  process.env.PUBLISHER_SETUP_USDT = "0";
  try {
    const waived = await quote();
    assert.deepEqual([waived.usdt, waived.setupUsdt, waived.requirements.amount], ["10", "0", "10000000"]);
    process.env.PUBLISHER_SETUP_USDT = "lots";
    await assert.rejects(quote(), /PUBLISHER_SETUP_USDT/);
  } finally {
    delete process.env.PUBLISHER_SETUP_USDT;
  }
  assert.equal((await quote()).setupUsdt, "10");
});

test("a payment for the wrong amount is rejected without settling", async () => {
  const { orderId, requirements } = await quote();
  const facilitator = recordingFacilitator();
  await assert.rejects(pay.submitPayment(orderId, payment(requirements, { value: "1000000" }), facilitator), /amount/);
  await assert.rejects(pay.submitPayment(orderId, { ...payment(requirements), accepted: { ...requirements, amount: "1000000" } }, facilitator), /amount/);
  assert.deepEqual(facilitator.calls, []);
  assert.equal((await orderRow(orderId)).status, "quoted");
});

test("a payment to the wrong address is rejected", async () => {
  const { orderId, requirements } = await quote();
  const facilitator = recordingFacilitator();
  await assert.rejects(pay.submitPayment(orderId, payment(requirements, { to: PAYER }), facilitator), /address/);
  await assert.rejects(pay.submitPayment(orderId, { ...payment(requirements), accepted: { ...requirements, network: "eip155:1" } }, facilitator), /network/);
  await assert.rejects(pay.submitPayment(orderId, { ...payment(requirements), accepted: { ...requirements, asset: PAYER } }, facilitator), /USD₮0/);
  assert.deepEqual(facilitator.calls, []);
});

test("a failed verify leaves the order quoted", async () => {
  const { orderId, requirements } = await quote();
  const facilitator = recordingFacilitator({ verify: async () => ({ isValid: false, invalidReason: "insufficient_funds" }) });
  await assert.rejects(pay.submitPayment(orderId, payment(requirements), facilitator), /insufficient_funds/);
  assert.deepEqual(facilitator.calls, ["verify"]);
  const row = await orderRow(orderId);
  assert.deepEqual([row.status, row.payment_nonce], ["quoted", null]);
});

test("a campaign is marked paid only after settlement succeeds", async () => {
  const { orderId, requirements, workspaceId } = await quote();
  const failing = recordingFacilitator({ settle: async () => ({ success: false, errorReason: "transaction_failed" }) });
  assert.deepEqual(await pay.submitPayment(orderId, payment(requirements), failing), { status: "settling", txHash: null, duplicate: false });
  assert.match((await orderRow(orderId)).error, /transaction_failed/);
  const later = () => new Date(Date.now() + 10 * 60_000);
  assert.equal(await pay.confirmSettlement(orderId, { authorizationOutcome: async () => ({ state: "unused" }), now: later, verifyTransfer: async () => ({ isValid: false }) }), "quoted", "once the failed authorization has expired unused, the order takes another payment");

  const ok = recordingFacilitator();
  const result = await pay.submitPayment(orderId, payment(requirements), ok);
  assert.equal(result.status, "paid");
  assert.equal(result.duplicate, false);
  const row = await orderRow(orderId);
  assert.deepEqual([row.status, row.payer, row.payment_tx], ["paid", PAYER.toLowerCase(), result.txHash]);
  const logged = await database.sql`SELECT action, detail FROM activity_log WHERE workspace_id = ${workspaceId} AND action = 'campaign_paid'`;
  assert.equal(logged.length, 1);
  assert.equal(logged[0].detail.payer.toLowerCase(), PAYER.toLowerCase());
});

test("duplicate payment submission returns the existing order", async () => {
  const { orderId, requirements } = await quote();
  const facilitator = recordingFacilitator();
  const signed = payment(requirements);
  const first = await pay.submitPayment(orderId, signed, facilitator);
  const again = await pay.submitPayment(orderId, signed, facilitator);
  assert.deepEqual(again, { status: "paid", txHash: first.txHash, duplicate: true });
  assert.equal(facilitator.calls.filter((call) => call === "settle").length, 1);
});

test("a payment already used for another campaign is refused", async () => {
  const a = await quote();
  const b = await quote();
  const signed = payment(a.requirements);
  await pay.submitPayment(a.orderId, signed, recordingFacilitator());
  const facilitator = recordingFacilitator();
  await assert.rejects(pay.submitPayment(b.orderId, { ...signed, accepted: b.requirements }, facilitator), /another campaign/);
  assert.equal(facilitator.calls.includes("settle"), false);
});

test("an expired quote is rejected", async () => {
  const { orderId, requirements } = await quote();
  await database.sql`UPDATE campaign_orders SET created_at = now() - interval '16 minutes' WHERE id = ${orderId}`;
  const facilitator = recordingFacilitator();
  await assert.rejects(pay.submitPayment(orderId, payment(requirements), facilitator), /expired/);
  assert.deepEqual(facilitator.calls, []);
});

test("an expired authorization is rejected", async () => {
  const { orderId, requirements } = await quote();
  const now = Math.floor(Date.now() / 1000);
  await assert.rejects(pay.submitPayment(orderId, payment(requirements, { validBefore: String(now - 1) }), recordingFacilitator()), /authorization/);
});

test("a settlement still pending leaves the order settling until the chain shows the fee paid", async () => {
  const { orderId, requirements } = await quote();
  const pendingTx = "0x" + "77".repeat(32);
  const facilitator = recordingFacilitator({ settle: async () => ({ success: false, pending: true, txHash: pendingTx }) });
  const signed = payment(requirements);
  assert.deepEqual(await pay.submitPayment(orderId, signed, facilitator), { status: "settling", txHash: pendingTx, duplicate: false });
  assert.equal((await orderRow(orderId)).status, "settling");
  await assert.rejects(pay.submitPayment(orderId, payment(requirements), recordingFacilitator()), /being confirmed/, "no second payment while one settles");

  assert.equal(await pay.confirmSettlement(orderId, { authorizationOutcome: async () => ({ state: "unused" }), now: () => new Date() }), "settling");
  const asked = [];
  assert.equal(await pay.confirmSettlement(orderId, { authorizationOutcome: async (authorization, required, txHash) => { asked.push([authorization.nonce, required.payTo, txHash]); return { state: "paid", txHash: pendingTx }; }, now: () => new Date() }), "paid");
  assert.deepEqual(asked, [[signed.payload.authorization.nonce, requirements.payTo, pendingTx]], "the pending transaction is the one checked");
  assert.deepEqual([(await orderRow(orderId)).status, (await orderRow(orderId)).payment_tx], ["paid", pendingTx]);
});

test("an authorization that expired unused returns the order to quoted", async () => {
  const { orderId, requirements } = await quote();
  await pay.submitPayment(orderId, payment(requirements), recordingFacilitator({ settle: async () => { throw new Error("socket hang up"); } })).catch(() => {});
  assert.equal((await orderRow(orderId)).status, "settling", "an unanswered settle may still have gone through");
  const later = () => new Date(Date.now() + 10 * 60_000);
  assert.equal(await pay.confirmSettlement(orderId, { authorizationOutcome: async () => ({ state: "unused" }), now: later }), "quoted");
  const row = await orderRow(orderId);
  assert.deepEqual([row.status, row.payment_nonce], ["quoted", null]);
});

test("a refund is sent once", async () => {
  const { orderId, requirements } = await quote();
  await pay.submitPayment(orderId, payment(requirements), recordingFacilitator());
  const sends = [];
  const operator = {
    address: PAY_TO,
    async read(call) { assert.equal(call.functionName, "balanceOf"); return 1_000_000_000n; },
    async prepare(call, label) { return { call, label }; },
    async broadcast({ call, label }) { sends.push([call.functionName, call.args, label]); return { hash: "0x" + "99".repeat(32), receipt: {} }; }
  };
  const first = await pay.refundOrder(operator, orderId);
  const second = await pay.refundOrder(operator, orderId);
  assert.equal(first, second);
  assert.equal(sends.length, 1);
  assert.equal(sends[0][0], "transfer");
  assert.equal(String(sends[0][1][0]).toLowerCase(), PAYER.toLowerCase());
  assert.equal(sends[0][1][1], 20_000_000n);
  assert.equal((await orderRow(orderId)).status, "refunded");
});

test("a refund waits when the operator holds too little USD₮0", async () => {
  const { orderId, requirements } = await quote();
  await pay.submitPayment(orderId, payment(requirements), recordingFacilitator());
  const operator = { address: PAY_TO, async read() { return 5n; }, async prepare() { throw new Error("must not prepare"); }, async broadcast() { throw new Error("must not send"); } };
  await assert.rejects(pay.refundOrder(operator, orderId), /float/);
  assert.equal((await orderRow(orderId)).refund_tx, null, "nothing was marked, so the refund can run once topped up");
});

test("a refund that fails before it is sent is not marked, so it runs again", async () => {
  const { orderId, requirements } = await quote();
  await pay.submitPayment(orderId, payment(requirements), recordingFacilitator());
  const funded = { address: PAY_TO, async read() { return 1_000_000_000n; } };
  const noGas = { ...funded, async prepare() { throw new Error("the operator wallet holds 0 OKB, too little for refund"); }, async broadcast() { throw new Error("must not send"); } };
  await assert.rejects(pay.refundOrder(noGas, orderId), /OKB/);
  assert.equal((await orderRow(orderId)).refund_tx, null, "nothing was sent, so nothing is marked");
  const topped = { ...funded, async prepare(call, label) { return { call, label }; }, async broadcast() { return { hash: "0x" + "98".repeat(32), receipt: {} }; } };
  assert.equal(await pay.refundOrder(topped, orderId), "0x" + "98".repeat(32));
});

// The customer is told "paid" or "settling" only when that is the truth, and never asked to pay again
// while a signed authorization could still move their money.
test("a settle answer without a clear success keeps the order settling", async () => {
  for (const answer of [{ success: true }, { success: false, pending: true }, { success: false, errorReason: "insufficient_balance" }]) {
    const { orderId, requirements } = await quote();
    assert.deepEqual(await pay.submitPayment(orderId, payment(requirements), recordingFacilitator({ settle: async () => answer })), { status: "settling", txHash: null, duplicate: false }, JSON.stringify(answer));
    assert.equal((await orderRow(orderId)).status, "settling", JSON.stringify(answer));
    await assert.rejects(pay.submitPayment(orderId, payment(requirements), recordingFacilitator()), /being confirmed/, JSON.stringify(answer));
  }
});

test("a payment is reported paid only when its order really is", async () => {
  const released = await quote();
  const releasing = recordingFacilitator({ settle: async () => {
    await database.sql`UPDATE campaign_orders SET status = 'quoted', payment_nonce = NULL WHERE id = ${released.orderId}`;
    return { success: true, pending: false, txHash: "0x" + "55".repeat(32), payer: PAYER };
  } });
  await assert.rejects(pay.submitPayment(released.orderId, payment(released.requirements), releasing), (error) => error.status === 409);
  assert.equal((await database.sql`SELECT 1 FROM activity_log WHERE workspace_id = ${released.workspaceId} AND action = 'campaign_paid'`).length, 0, "nothing is logged as paid");

  const confirmed = await quote();
  const raced = recordingFacilitator({ settle: async () => {
    await database.sql`UPDATE campaign_orders SET status = 'paid' WHERE id = ${confirmed.orderId}`;
    return { success: true, pending: false, txHash: "0x" + "56".repeat(32), payer: PAYER };
  } });
  assert.equal((await pay.submitPayment(confirmed.orderId, payment(confirmed.requirements), raced)).status, "paid", "already recorded by the chain check");
  assert.equal((await database.sql`SELECT 1 FROM activity_log WHERE workspace_id = ${confirmed.workspaceId} AND action = 'campaign_paid'`).length, 0, "and not logged twice");
});

test("a transfer left settling is confirmed from the chain, and never released while the chain cannot be read", async (t) => {
  const { workspaceId } = await users.ensureUser(PAYER);
  const publisher = await publishers.createPublisher(workspaceId, { kind: "brand", name: "Allbirds" });
  const { orderId, requirements } = await pay.createQuote({ workspaceId, publisherId: publisher.id, subject: "Allbirds", brief: BRIEF, submittedBy: PAYER, baseUrl: "https://flusso.example" });
  const txHash = "0x" + randomBytes(32).toString("hex");
  const unanswered = { kind: "transfer", async verify() { return { isValid: true, payer: PAYER, paidAt: new Date() }; }, async settle() { throw new Error("socket hang up"); } };
  const logged = t.mock.method(console, "error", () => {});
  await assert.rejects(pay.submitPayment(orderId, { x402Version: 2, accepted: requirements, payload: { transaction: txHash } }, unanswered), (error) => error.status === 502);
  // The customer sees the stored error, so the raw one goes only to Flusso's log.
  assert.equal((await orderRow(orderId)).error, "the payment is being checked on X Layer, because its confirmation did not arrive");
  assert.match(String(logged.mock.calls[0]?.arguments[0]), new RegExp(orderId + ".*socket hang up"));
  const deps = (verifyTransfer) => ({ authorizationOutcome: async () => ({ state: "unused" }), now: () => new Date(), verifyTransfer });
  assert.equal(await pay.confirmSettlement(orderId, deps(async () => { throw new Error("rpc down"); })), "settling");
  assert.equal(await pay.confirmSettlement(orderId, deps(async () => ({ isValid: true, payer: PAYER }))), "paid");
  assert.equal((await orderRow(orderId)).payment_tx, txHash);
});

// The security review found that a used nonce was taken as payment: the payer can use their own nonce
// with a transfer to themselves, Flusso's settle then fails, and the order was marked paid (and could
// be refunded from the operator's float). With OKX, the chain must show the fee arriving.
const okxLike = (settle) => ({ kind: "okx", calls: [], async verify(p) { return { isValid: true, payer: p.payload.authorization.from }; }, settle });
const outcomes = (byTx) => ({ asked: [], async authorizationOutcome(_authorization, _required, txHash) { this.asked.push(txHash); return byTx(txHash); } });

test("an authorization whose nonce is already used is refused before settling", async () => {
  const { orderId, requirements } = await quote();
  let settled = false;
  const chain = outcomes(() => ({ state: "not-paid", reason: "used elsewhere" }));
  await assert.rejects(pay.submitPayment(orderId, payment(requirements), okxLike(async () => { settled = true; return { success: true, txHash: "0x" + "aa".repeat(32) }; }), chain), (error) => error.status === 409 && /already used/.test(error.message));
  assert.equal(settled, false);
  assert.deepEqual([(await orderRow(orderId)).status, chain.asked], ["quoted", [null]]);
});

test("a settlement counts only when its transaction moved the fee to Flusso", async () => {
  const good = "0x" + "ab".repeat(32);
  const bad = "0x" + "cd".repeat(32);
  const chain = outcomes((txHash) => (txHash === null ? { state: "unused" } : txHash === good ? { state: "paid", txHash: good } : { state: "not-paid", reason: "no transfer of the fee" }));
  const paid = await quote();
  assert.deepEqual(await pay.submitPayment(paid.orderId, payment(paid.requirements), okxLike(async () => ({ success: true, txHash: good })), chain), { status: "paid", txHash: good, duplicate: false });
  const refused = await quote();
  await assert.rejects(pay.submitPayment(refused.orderId, payment(refused.requirements), okxLike(async () => ({ success: true, txHash: bad })), chain), (error) => error.status === 402);
  const row = await orderRow(refused.orderId);
  assert.deepEqual([row.status, row.payer, row.payment_nonce], ["quoted", null, null], "not paid, so nothing can be refunded");
  // OKX says it settled, but the chain doesn't show the transaction yet: the order waits.
  const unseen = "0x" + "ef".repeat(32);
  const waiting = await quote();
  assert.deepEqual(await pay.submitPayment(waiting.orderId, payment(waiting.requirements), okxLike(async () => ({ success: true, txHash: unseen })), outcomes(() => ({ state: "unused" }))), { status: "settling", txHash: unseen, duplicate: false });
  assert.equal((await orderRow(waiting.orderId)).status, "settling");
});

test("an order left settling is paid only by a verified transfer, never by a used nonce alone", async (t) => {
  t.mock.method(console, "error", () => {});
  const { orderId, requirements } = await quote();
  await pay.submitPayment(orderId, payment(requirements), okxLike(async () => { throw new Error("settle failed: nonce already used"); }), outcomes(() => ({ state: "unused" }))).catch(() => {});
  assert.equal((await orderRow(orderId)).status, "settling");
  assert.equal(await pay.confirmSettlement(orderId, { authorizationOutcome: async () => ({ state: "not-paid", reason: "the nonce paid someone else" }), now: () => new Date() }), "quoted");
  const row = await orderRow(orderId);
  assert.deepEqual([row.status, row.payer, row.payment_tx], ["quoted", null, null]);
  assert.match(row.error, /did not pay/);
});

// The chain check itself, on made-up receipts.
const EVENTS = parseAbi(["event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)", "event Transfer(address indexed from, address indexed to, uint256 value)"]);
const OTHER = "0x00000000000000000000000000000000000ab0de"; // neither the payer nor Flusso
const usedLog = (from, nonce) => ({ address: USDT, topics: encodeEventTopics({ abi: EVENTS, eventName: "AuthorizationUsed", args: { authorizer: from, nonce } }), data: "0x" });
const transferLog = (from, to, value) => ({ address: USDT, topics: encodeEventTopics({ abi: EVENTS, eventName: "Transfer", args: { from, to } }), data: encodeAbiParameters([{ type: "uint256" }], [BigInt(value)]) });
function fakeChain({ used = true, found = [], receipts = {} } = {}) {
  return {
    async readContract() { return used; },
    async getBlockNumber() { return 100_000n; },
    async getLogs() { return found.map((transactionHash) => ({ transactionHash })); },
    async getTransactionReceipt({ hash }) { if (!receipts[hash]) throw new Error("Transaction receipt with hash " + hash + " could not be found."); return receipts[hash]; }
  };
}

test("the chain check needs the fee, from the payer to Flusso, right after this authorization's log", async () => {
  const { requirements } = await quote();
  const auth = payment(requirements).payload.authorization;
  const tx = "0x" + "12".repeat(32);
  const receipt = (logs, status = "success") => ({ [tx]: { status, logs } });
  const check = (chain, txHash = null) => pay.usdtAuthorizationOutcome(chain)(auth, requirements, txHash);
  const fee = transferLog(PAYER, requirements.payTo, requirements.amount);

  assert.deepEqual(await check(fakeChain({ used: false })), { state: "unused" });
  assert.deepEqual(await check(fakeChain({ found: [tx], receipts: receipt([usedLog(PAYER, auth.nonce), fee]) })), { state: "paid", txHash: tx });
  const notPaid = async (chain, txHash) => (await check(chain, txHash)).state;
  // USD₮0 logs AuthorizationUsed and then the Transfer (chain/test/usdt0-authorization.fork.test.js).
  assert.equal(await notPaid(fakeChain({ receipts: receipt([fee, usedLog(PAYER, auth.nonce)]) }), tx), "not-paid", "a fee logged before the authorization belongs to another one");
  // One transaction using two authorizations: A pays the fee, B (this order's nonce) moves nothing.
  // A's fee sits right before B's AuthorizationUsed, and must not pay for B too.
  const otherNonce = "0x" + "ab".repeat(32);
  assert.equal(await notPaid(fakeChain({ receipts: receipt([usedLog(PAYER, otherNonce), fee, usedLog(PAYER, auth.nonce), transferLog(PAYER, PAYER, "0")]) }), tx), "not-paid", "one fee paying for two orders");
  assert.equal(await notPaid(fakeChain({ found: [tx], receipts: receipt([usedLog(PAYER, auth.nonce), transferLog(PAYER, OTHER, requirements.amount)]) })), "not-paid", "the nonce paid someone else");
  assert.equal(await notPaid(fakeChain({ found: [tx], receipts: receipt([usedLog(PAYER, auth.nonce), transferLog(PAYER, requirements.payTo, "1")]) })), "not-paid", "too little");
  assert.equal(await notPaid(fakeChain({ found: [tx], receipts: receipt([usedLog(PAYER, auth.nonce), fee], "reverted") })), "not-paid");
  assert.equal(await notPaid(fakeChain({ found: [tx], receipts: receipt([fee, transferLog(PAYER, OTHER, "0"), usedLog(PAYER, auth.nonce)]) })), "not-paid", "a fee paid in the same transaction but for another authorization");
  assert.equal(await notPaid(fakeChain({ found: [tx], receipts: receipt([usedLog(OTHER, auth.nonce), fee]) })), "not-paid", "another payer's authorization");
  assert.equal(await notPaid(fakeChain({ found: [] })), "not-paid", "used, but no transaction using it was found");
  assert.deepEqual(await check(fakeChain({ used: false, receipts: {} }), tx), { state: "unused" }, "a transaction not mined yet: wait");
});

// Anyone holding a signed authorization can submit it, so the facilitator's transaction can lose to
// another that used the nonce first and paid the fee. The nonce, not the reported hash, decides.
test("a reported transaction that did not pay falls back to the transaction that used the nonce", async () => {
  const { requirements } = await quote();
  const auth = payment(requirements).payload.authorization;
  const reported = "0x" + "12".repeat(32);
  const winner = "0x" + "56".repeat(32);
  const check = (chain) => pay.usdtAuthorizationOutcome(chain)(auth, requirements, reported);
  const fee = transferLog(PAYER, requirements.payTo, requirements.amount);
  const paid = { status: "success", logs: [usedLog(PAYER, auth.nonce), fee] };

  assert.deepEqual(await check(fakeChain({ found: [winner], receipts: { [reported]: { status: "reverted", logs: [] }, [winner]: paid } })), { state: "paid", txHash: winner }, "front-run, and the front-runner's transaction paid");
  assert.deepEqual(await check(fakeChain({ found: [winner], receipts: { [winner]: paid } })), { state: "paid", txHash: winner }, "the reported hash never mined; another did");
  assert.equal((await check(fakeChain({ found: [winner], receipts: { [reported]: { status: "reverted", logs: [] }, [winner]: { status: "success", logs: [usedLog(PAYER, auth.nonce), transferLog(PAYER, OTHER, requirements.amount)] } } }))).state, "not-paid", "the nonce paid someone else");
  assert.deepEqual(await check(fakeChain({ used: false, receipts: { [reported]: { status: "reverted", logs: [] } } })), { state: "unused" }, "the nonce is still unused: it can still pay");
});

// The public RPC answers eth_getLogs over at most 100 blocks; a wider query throws, and a settling
// order whose check throws on every tick held up the worker.
test("the nonce's transaction is looked for 100 blocks at a time, newest first", async () => {
  const { requirements } = await quote();
  const auth = payment(requirements).payload.authorization;
  const tx = "0x" + "34".repeat(32);
  const ranges = [];
  const chain = {
    async readContract() { return true; },
    async getBlockNumber() { return 100_000n; },
    async getLogs({ fromBlock, toBlock }) {
      if (toBlock - fromBlock + 1n > 100n) throw new Error("block range exceeds 100");
      ranges.push([fromBlock, toBlock]);
      return fromBlock <= 99_750n && 99_750n <= toBlock ? [{ transactionHash: tx }] : [];
    },
    async getTransactionReceipt() { return { status: "success", logs: [usedLog(PAYER, auth.nonce), transferLog(PAYER, requirements.payTo, requirements.amount)] }; }
  };
  assert.deepEqual(await pay.usdtAuthorizationOutcome(chain)(auth, requirements, null), { state: "paid", txHash: tx });
  assert.deepEqual(ranges, [[99_901n, 100_000n], [99_801n, 99_900n], [99_701n, 99_800n]]);
});

test("fake payments are refused in production", () => {
  assert.throws(() => pay.facilitatorFromEnv({ PAYMENTS_MODE: "fake", NODE_ENV: "production" }), /production/);
  assert.equal(pay.facilitatorFromEnv({ PAYMENTS_MODE: "fake", NODE_ENV: "development" }).kind, "fake");
  assert.throws(() => pay.facilitatorFromEnv({ PAYMENTS_MODE: "nonsense" }), /PAYMENTS_MODE/);
});

test("the OKX facilitator signs each request and settles synchronously, as OKX's client does", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), init });
    const path = new URL(String(url)).pathname;
    const data = path.endsWith("/verify") ? { isValid: true, payer: PAYER } : { success: true, status: "success", transaction: "0x" + "ab".repeat(32), network: "eip155:196", payer: PAYER };
    return new Response(JSON.stringify({ code: "0", data, msg: "" }), { status: 200 });
  };
  const env = { OKX_API_KEY: "key", OKX_SECRET_KEY: "secret", OKX_PASSPHRASE: "phrase" };
  const okx = pay.okxFacilitator(env, fetchImpl);
  const requirements = pay.buildRequirements({ atomic: 30_000_000n, payTo: PAY_TO });
  const signed = payment(requirements);
  assert.deepEqual(await okx.verify(signed, requirements), { isValid: true, invalidReason: undefined, payer: PAYER });
  assert.deepEqual(await okx.settle(signed, requirements), { success: true, pending: false, txHash: "0x" + "ab".repeat(32), errorReason: undefined, payer: PAYER });

  const [verifyCall, settleCall] = seen;
  assert.equal(verifyCall.url, "https://web3.okx.com/api/v6/pay/x402/verify");
  const headers = verifyCall.init.headers;
  const expected = createHmac("sha256", "secret").update(headers["OK-ACCESS-TIMESTAMP"] + "POST" + "/api/v6/pay/x402/verify" + verifyCall.init.body).digest("base64");
  assert.equal(headers["OK-ACCESS-SIGN"], expected);
  assert.deepEqual([headers["OK-ACCESS-KEY"], headers["OK-ACCESS-PASSPHRASE"]], ["key", "phrase"]);
  assert.deepEqual(JSON.parse(verifyCall.init.body), { x402Version: 2, paymentPayload: signed, paymentRequirements: requirements });
  assert.equal(JSON.parse(settleCall.init.body).syncSettle, true);

  const refusing = pay.okxFacilitator(env, async () => new Response(JSON.stringify({ code: "50113", msg: "Invalid sign" }), { status: 200 }));
  await assert.rejects(refusing.verify(signed, requirements), /Invalid sign/);
  assert.throws(() => pay.okxFacilitator({}, fetchImpl), /OKX_API_KEY/);
});

test("the transfer fallback accepts only an exact USD₮0 transfer to Flusso", async () => {
  const requirements = pay.buildRequirements({ atomic: 30_000_000n, payTo: PAY_TO });
  const txHash = "0x" + "cd".repeat(32);
  const topic = (address) => "0x" + "0".repeat(24) + address.slice(2).toLowerCase();
  const transferLog = (value, to = PAY_TO, token = USDT) => ({
    address: token,
    topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", topic(PAYER), topic(to)],
    data: "0x" + value.toString(16).padStart(64, "0")
  });
  const client = (logs, status = "success") => ({
    async getTransactionReceipt() { return { status, logs, blockNumber: 77n }; },
    async getBlock({ blockNumber }) { assert.equal(blockNumber, 77n); return { timestamp: 1_800_000_000n }; }
  });
  const submitted = { x402Version: 2, accepted: requirements, payload: { transaction: txHash } };
  assert.deepEqual(await pay.transferFacilitator(client([transferLog(30_000_000n)])).verify(submitted, requirements), { isValid: true, payer: PAYER, paidAt: new Date(1_800_000_000_000) }, "it reports when the transfer was mined");
  assert.equal((await pay.transferFacilitator(client([transferLog(29_000_000n)])).verify(submitted, requirements)).isValid, false);
  assert.equal((await pay.transferFacilitator(client([transferLog(30_000_000n, PAYER)])).verify(submitted, requirements)).isValid, false);
  assert.equal((await pay.transferFacilitator(client([transferLog(30_000_000n, PAY_TO, PAYER)])).verify(submitted, requirements)).isValid, false, "another token does not count");
  assert.equal((await pay.transferFacilitator(client([transferLog(30_000_000n)], "reverted")).verify(submitted, requirements)).isValid, false);
  assert.deepEqual(await pay.transferFacilitator(client([transferLog(30_000_000n)])).settle(submitted, requirements), { success: true, pending: false, txHash, payer: PAYER });
});

// A plain transfer proves only who sent money, and when. It pays for a campaign only when the
// signed-in wallet that asked for the quote sent it after the quote was made.
test("a transfer pays only for its own sender's quote, made before it was sent", async () => {
  const transferPayment = (requirements) => ({ x402Version: 2, accepted: requirements, payload: { transaction: "0x" + randomBytes(32).toString("hex") } });
  const checker = ({ from = PAYER, minedAt = new Date() } = {}) => {
    const calls = [];
    return {
      calls,
      kind: "transfer",
      async verify() { calls.push("verify"); return { isValid: true, payer: from, paidAt: minedAt }; },
      async settle(p) { calls.push("settle"); return { success: true, pending: false, txHash: p.payload.transaction, payer: from }; }
    };
  };
  const quoteBy = async (submittedBy) => {
    const owner = "0x" + randomBytes(20).toString("hex");
    const { workspaceId } = await users.ensureUser(owner);
    const publisher = await publishers.createPublisher(workspaceId, { kind: "brand", name: "Allbirds" });
    return pay.createQuote({ workspaceId, publisherId: publisher.id, subject: "Allbirds", brief: BRIEF, submittedBy: submittedBy ?? owner, baseUrl: "https://flusso.example" });
  };

  const mine = await quoteBy(PAYER);
  const ok = checker();
  assert.equal((await pay.submitPayment(mine.orderId, transferPayment(mine.requirements), ok)).status, "paid");

  const agent = await quoteBy("key:3f6c1a2b");
  const refused = checker();
  await assert.rejects(pay.submitPayment(agent.orderId, transferPayment(agent.requirements), refused), (error) => error.status === 400 && /x402/.test(error.message));
  assert.deepEqual(refused.calls, [], "an API key's quote never takes a transfer");

  const someoneElse = await quoteBy();
  await assert.rejects(pay.submitPayment(someoneElse.orderId, transferPayment(someoneElse.requirements), checker()), (error) => error.status === 403);

  const early = await quoteBy(PAYER);
  const before = new Date(Date.now() - 10 * 60_000);
  await assert.rejects(pay.submitPayment(early.orderId, transferPayment(early.requirements), checker({ minedAt: before })), (error) => error.status === 400 && /before the quote/.test(error.message));
  await assert.rejects(pay.submitPayment(early.orderId, transferPayment(early.requirements), checker({ minedAt: null })), (error) => error.status === 400, "a transfer with no known time is refused");
  assert.equal((await orderRow(early.orderId)).status, "quoted");
});

test("a payment header decodes from base64 JSON, and junk is refused", () => {
  const requirements = pay.buildRequirements({ atomic: 30_000_000n, payTo: PAY_TO });
  const signed = payment(requirements);
  assert.deepEqual(pay.decodePaymentHeader(Buffer.from(JSON.stringify(signed)).toString("base64")), signed);
  assert.throws(() => pay.decodePaymentHeader("not base64 json"), /payment/i);
});

test("a workspace lists only its own campaigns, newest first", async () => {
  const mine = await quote();
  const second = await pay.createQuote({ workspaceId: mine.workspaceId, publisherId: (await database.sql`SELECT publisher_id FROM campaign_orders WHERE id = ${mine.orderId}`)[0].publisher_id, subject: "Second", brief: BRIEF, submittedBy: mine.owner, baseUrl: "https://flusso.example" });
  await database.sql`UPDATE campaign_orders SET created_at = created_at + interval '1 second' WHERE id = ${second.orderId}`;
  await quote();
  const listed = await pay.listOrders(mine.workspaceId);
  assert.deepEqual(listed.map((order) => order.id), [second.orderId, mine.orderId]);
  assert.equal(listed[0].feeAtomic, 20_000_000n);
});
