import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import process from "node:process";
import { after, before, test } from "node:test";
import { KeeperInterferenceError, LoopInvariantError } from "../lib/loop/run-loop.ts";
import { processOrder, retryDelayMs } from "../lib/jobs/process-order.ts";
import { useTestDatabase } from "./helpers/test-database.mjs";

process.env.OPERATOR_PRIVATE_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";
process.env.PUBLIC_BASE_URL = "https://flusso.example";
const T0 = new Date("2026-11-27T12:00:00.000Z");
const RECEIPT = "https://allbirds-2-1.tapekit.org/c/0f6b1c2d3e4f40718293a4b5c6d7e8f9/index.html";

// Fakes only: the order lives in memory, and every step records itself.
function harness({ status = "paid", keeper = "0x3333333333333333333333333333333333333333", loopResult = "approved", fail = {} } = {}) {
  const order = { id: "order-1", workspaceId: "ws-1", publisherId: "pub-1", subject: "Allbirds", brief: {}, submittedBy: "0xabc", feeAtomic: 30_000_000n, requirements: {}, payment: null, payer: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", paymentTx: "0x01", status, attempts: 0, nextAttemptAt: null, firstFailureAt: null, error: null, receiptUrl: null, refundTx: null, checksFromBlock: null, createdAt: T0 };
  const steps = [];
  const statuses = [];
  let clock = T0;
  const state = { keeper };
  const deps = {
    orders: {
      async load() { return { ...order }; },
      async setStatus(_id, next, patch = {}) { statuses.push(next); Object.assign(order, patch, { status: next }); },
      async scheduleRetry(_id, error, now) { steps.push("retry"); order.attempts += 1; order.firstFailureAt ??= now; order.error = error; }
    },
    async generate() { steps.push("generate"); if (fail.generate) throw fail.generate; return { pack: { id: "pack" } }; },
    async keeperOf() { return state.keeper; },
    async onboard() { steps.push("onboard"); state.keeper = "0x3333333333333333333333333333333333333333"; },
    async loop(_order, pack) { steps.push("loop"); if (fail.loop) throw fail.loop; return { result: loopResult, pack, checks: [] }; },
    async renderImages() { steps.push("images"); if (fail.images) throw fail.images; },
    async publish() { steps.push("publish"); if (fail.publish) throw fail.publish; return RECEIPT; },
    async refund() { steps.push("refund"); if (fail.refund) throw fail.refund; return "0x" + "99".repeat(32); },
    async alert(message) { steps.push("alert: " + message); },
    now: () => clock
  };
  return { order, steps, statuses, deps, setClock: (date) => { clock = date; } };
}

test("the happy path publishes and records the receipt URL", async () => {
  const h = harness();
  await processOrder("order-1", h.deps);
  assert.deepEqual(h.statuses, ["generating", "checking", "publishing", "published"]);
  assert.deepEqual(h.steps, ["generate", "loop", "images", "publish"]);
  assert.equal(h.order.receiptUrl, RECEIPT);
});

// Customers get the images with the posts, made once the checks pass.
test("images are made after approval and before the receipt; a held campaign gets none", async () => {
  const held = harness({ loopResult: "held" });
  await processOrder("order-1", held.deps);
  assert.equal(held.steps.includes("images"), false);
  const broken = harness({ fail: { images: new Error("database down") } });
  await processOrder("order-1", broken.deps);
  assert.deepEqual(broken.steps, ["generate", "loop", "images", "retry"], "no receipt until the images are done");
  assert.equal(broken.order.status, "publishing");
});

test("a held campaign is refunded automatically", async () => {
  const h = harness({ loopResult: "held" });
  await processOrder("order-1", h.deps);
  assert.deepEqual(h.statuses, ["generating", "checking", "held", "refunded"]);
  assert.deepEqual(h.steps, ["generate", "loop", "refund"]);
  assert.equal(h.order.refundTx, "0x" + "99".repeat(32));
});

test("chain outage retries, then refunds after 24 hours", async () => {
  const h = harness({ fail: { loop: new Error("rpc.xlayer.tech: connection refused") } });
  await processOrder("order-1", h.deps);
  assert.equal(h.order.status, "checking");
  assert.equal(h.order.attempts, 1);
  h.setClock(new Date(T0.getTime() + 60 * 60_000));
  await processOrder("order-1", h.deps);
  assert.equal(h.order.attempts, 2);
  assert.equal(h.steps.includes("refund"), false);
  h.setClock(new Date(T0.getTime() + 25 * 60 * 60_000));
  await processOrder("order-1", h.deps);
  assert.deepEqual(h.statuses.slice(-2), ["failed", "refunded"]);
  assert.ok(h.steps.some((step) => step.startsWith("alert: ") && step.includes("24 hours")));
  assert.equal(h.steps.filter((step) => step === "refund").length, 1);
});

// Once the circuit approved the campaign the customer has their posts. The publisher can also write to
// the receipt's directory (spec 6.7), so a refund here would pay it to break the receipt upload.
test("an approved campaign whose receipt fails for 24 hours stops for a person, with no automatic refund", async () => {
  const h = harness({ fail: { publish: new Error("c/…/index.html is incomplete on-chain: 1 of 3 chunks") } });
  await processOrder("order-1", h.deps);
  assert.equal(h.order.status, "publishing");
  h.setClock(new Date(T0.getTime() + 25 * 60 * 60_000));
  await processOrder("order-1", h.deps);
  assert.equal(h.order.status, "stopped");
  assert.equal(h.steps.includes("refund"), false);
  assert.ok(h.steps.some((step) => step.startsWith("alert: ") && /approved/.test(step) && /no automatic refund/.test(step)), h.steps.join("\n"));
});

test("a settling order whose chain check fails is deferred, and the others are still confirmed", async () => {
  const { confirmEach } = await import("../lib/jobs/settle-batch.ts");
  const confirmed = [];
  const deferred = [];
  const logged = [];
  await confirmEach(
    ["a", "b", "c"],
    async (id) => { if (id === "a") throw new Error("block range exceeds 100"); confirmed.push(id); },
    async (id) => { deferred.push(id); },
    (message) => logged.push(message)
  );
  assert.deepEqual([confirmed, deferred], [["b", "c"], ["a"]]);
  assert.match(logged[0], /settling order a/);
});

test("restarted worker continues a checking order", async () => {
  const h = harness({ status: "checking" });
  await processOrder("order-1", h.deps);
  assert.deepEqual(h.statuses, ["publishing", "published"], "no step before checking runs again");
  assert.deepEqual(h.steps, ["generate", "loop", "images", "publish"], "generate returns the saved campaign");
});

test("onboarding runs only for a publisher without a keeper", async () => {
  const fresh = harness({ keeper: null });
  await processOrder("order-1", fresh.deps);
  assert.deepEqual(fresh.steps, ["generate", "onboard", "loop", "images", "publish"]);
  const onboarded = harness();
  await processOrder("order-1", onboarded.deps);
  assert.equal(onboarded.steps.includes("onboard"), false);
});

test("a failed generation never reaches the chain", async () => {
  const h = harness({ keeper: null, fail: { generate: new Error("OpenRouter: 503") } });
  await processOrder("order-1", h.deps);
  assert.deepEqual(h.steps, ["generate", "retry"]);
  assert.equal(h.order.status, "generating");
  assert.match(h.order.error, /503/);
});

// viem's errors name the RPC address, whose path or query can be a key; alerts leave the server.
test("stored errors and alerts keep only an address's host, never its key or login", async () => {
  const h = harness({ fail: { loop: new Error("HTTP request failed.\n\nURL: https://rpc.example:8443/v2/SECRET?dkey=SECRET\nDatabase: postgresql://SECRET:SEC@RET@db.example/neondb") } });
  await processOrder("order-1", h.deps);
  assert.equal(h.order.error, "HTTP request failed.\n\nURL: https://rpc.example:8443\nDatabase: postgresql://db.example");
  h.setClock(new Date(T0.getTime() + 25 * 60 * 60_000));
  await processOrder("order-1", h.deps);
  assert.equal(h.order.status, "refunded");
  assert.ok(h.steps.some((step) => step.startsWith("alert: ") && step.includes("rpc.example:8443")));
  assert.doesNotMatch([h.order.error, ...h.steps].join("\n"), /SECRET|RET@/);
});

test("a loop invariant error alerts a person straight away and still retries", async () => {
  const h = harness({ fail: { loop: new LoopInvariantError("the keeper numbered check 2 as attempt 5") } });
  await processOrder("order-1", h.deps);
  assert.ok(h.steps.some((step) => step.startsWith("alert: ") && step.includes("attempt 5")));
  assert.equal(h.steps.at(-1), "retry");
});

test("interference by the publisher stops the order without a refund and alerts a person", async () => {
  for (const step of ["loop", "publish"]) {
    const h = harness({ fail: { [step]: new KeeperInterferenceError("check 1 was sent by 0x00000000000000000000000000000000000a0001, not by Flusso") } });
    await processOrder("order-1", h.deps);
    assert.equal(h.order.status, "stopped", step);
    assert.equal(h.steps.includes("refund"), false, step + ": no refund");
    assert.equal(h.steps.includes("retry"), false, step + ": no retry");
    assert.ok(h.steps.some((entry) => entry.startsWith("alert: ") && entry.includes("0x00000000000000000000000000000000000a0001")), step);
    const later = harness({ status: "stopped" });
    await processOrder("order-1", later.deps);
    assert.deepEqual(later.steps, [], "a stopped order is left alone");
  }
});

test("a refund that fails stays due, so it is tried again", async () => {
  const h = harness({ loopResult: "held", fail: { refund: new Error("the operator's USD₮0 float is below the refund") } });
  await processOrder("order-1", h.deps);
  assert.equal(h.order.status, "held");
  assert.equal(h.steps.at(-1), "retry");
  const again = harness({ status: "held" });
  await processOrder("order-1", again.deps);
  assert.deepEqual(again.steps, ["refund"]);
  assert.deepEqual(again.statuses, ["refunded"]);
});

test("finished and unpaid orders are left alone", async () => {
  for (const status of ["quoted", "settling", "published", "refunded"]) {
    const h = harness({ status });
    await processOrder("order-1", h.deps);
    assert.deepEqual([h.steps, h.statuses], [[], []], status);
  }
});

test("retries wait 1, 5, 15 and 60 minutes, then hourly", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 9].map((attempts) => retryDelayMs(attempts) / 60_000), [1, 5, 15, 60, 60, 60]);
});

// The queue in Postgres.
let database;
let queue;
let users;
let publishers;
let payments;
before(async () => {
  database = await useTestDatabase();
  await (await import("../lib/accounts/schema.ts")).ensureAccountSchema();
  queue = await import("../lib/jobs/queue.ts");
  users = await import("../lib/accounts/users.ts");
  publishers = await import("../lib/publishers/store.ts");
  payments = await import("../lib/payments/orders.ts");
});
after(async () => { await database.close(); });

async function newOrder(status) {
  const owner = "0x" + randomBytes(20).toString("hex");
  const { workspaceId } = await users.ensureUser(owner);
  const publisher = await publishers.createPublisher(workspaceId, { kind: "brand", name: "Brand" });
  const { orderId } = await payments.createQuote({ workspaceId, publisherId: publisher.id, subject: "Brand", brief: { website: "https://brand.example", goal: "Grow newsletter signups", platforms: ["X"] }, submittedBy: owner, baseUrl: "https://flusso.example" });
  await database.sql`UPDATE campaign_orders SET status = ${status}, created_at = now() - interval '1 hour' WHERE id = ${orderId}`;
  return orderId;
}

test("the queue hands out one due order at a time, and never one another worker holds", async () => {
  await database.sql`UPDATE campaign_orders SET status = 'published'`;
  const quoted = await newOrder("quoted");
  const later = await newOrder("checking");
  await database.sql`UPDATE campaign_orders SET next_attempt_at = now() + interval '10 minutes' WHERE id = ${later}`;
  const due = await newOrder("paid");
  const first = await queue.claimNextOrder();
  assert.equal(first?.id, due);
  assert.equal(await queue.claimNextOrder(), null, "the claimed order is leased; the others are not due or not paid");
  await queue.releaseOrder(first.id, first.token);
  assert.equal((await queue.claimNextOrder())?.id, due, "released, it can be claimed again");
  assert.notEqual(quoted, due);
});

test("a retry is scheduled with backoff and remembers the first failure", async () => {
  const id = await newOrder("checking");
  const store = queue.dbOrderStore;
  const now = new Date();
  await store.scheduleRetry(id, "rpc down", now);
  await store.scheduleRetry(id, "rpc still down", new Date(now.getTime() + 60_000));
  const order = await store.load(id);
  assert.equal(order.attempts, 2);
  assert.equal(order.error, "rpc still down");
  assert.equal(order.firstFailureAt.getTime(), now.getTime(), "the first failure is kept");
  assert.equal(order.nextAttemptAt.getTime(), now.getTime() + 60_000 + 5 * 60_000, "the second retry waits 5 minutes");
  await store.setStatus(id, "published", { receiptUrl: RECEIPT, error: null });
  const done = await store.load(id);
  assert.deepEqual([done.status, done.receiptUrl, done.error], ["published", RECEIPT, null]);
});

test("checks round-trip through Postgres, and a recorded action is never erased", async () => {
  const { loadChecks, recordCheck } = await import("../lib/jobs/checks-store.ts");
  const id = await newOrder("checking");
  const check = { attempt: 1, measurements: { unsupported: 2, conflicts: 0, timeSensitive: 1, missingPrimary: false, stale: true, agentMissing: false }, inputBits: [0, 1, 0, 0, 1, 0, 0, 1, 0], output: { decision: "REPAIR", failClaims: true, failSources: true, failAgent: false }, txHash: "0x" + "ab".repeat(32), action: null };
  await recordCheck(id, check);
  await recordCheck(id, { ...check, action: "Claims: 2 sent to repair (2 unsupported); 2 rewritten with supported wording." });
  await recordCheck(id, { ...check, action: null });
  assert.deepEqual(await loadChecks(id), [{ ...check, action: "Claims: 2 sent to repair (2 unsupported); 2 rewritten with supported wording." }]);
});

// A retried publish must render the same bytes, or the upload restarts at chunk 0 and the receipt's
// hash changes with every attempt.
test("a receipt keeps one publish time across attempts, so an interrupted upload resumes", async () => {
  const { receiptPublishedAt } = await import("../lib/jobs/checks-store.ts");
  const id = await newOrder("publishing");
  const first = await receiptPublishedAt(id);
  const { setTimeout: sleep } = await import("node:timers/promises");
  await sleep(20);
  const second = await receiptPublishedAt(id);
  assert.ok(first instanceof Date && !Number.isNaN(first.getTime()));
  assert.equal(second.toISOString(), first.toISOString());
});
