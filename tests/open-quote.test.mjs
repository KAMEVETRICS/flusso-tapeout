import assert from "node:assert/strict";
import { test } from "node:test";
import { browserPaymentMode, openQuote, QUOTE_MINUTES } from "../lib/payments/open-quote.ts";

const CREATED = new Date("2026-12-01T12:00:00.000Z");
const REQUIREMENTS = { scheme: "exact", network: "eip155:196", amount: "25000000" };
const order = (status) => ({ status, createdAt: CREATED, requirements: REQUIREMENTS });
const after = (ms) => new Date(CREATED.getTime() + ms);
const LIMIT = QUOTE_MINUTES * 60_000;

test("an unpaid order can be paid until its quote expires", () => {
  const open = { expired: false, requirements: REQUIREMENTS, paymentMode: "x402" };
  assert.deepEqual(openQuote(order("quoted"), after(0), {}), open);
  assert.deepEqual(openQuote(order("quoted"), after(LIMIT), {}), open, "the last moment still counts");
  assert.deepEqual(openQuote(order("quoted"), after(LIMIT + 1), {}), { expired: true }, "and nothing to sign is sent after it");
});

test("an order that is paid, or whose payment is being confirmed, has no quote to pay", () => {
  for (const status of ["settling", "paid", "generating", "checking", "publishing", "published", "held", "failed", "refunded", "stopped"]) {
    assert.equal(openQuote(order(status), after(0), {}), null, status);
  }
});

test("the browser sends the transfer itself only under the fallback", () => {
  assert.equal(browserPaymentMode({ PAYMENTS_MODE: " Transfer " }), "transfer");
  for (const env of [{}, { PAYMENTS_MODE: "x402" }, { PAYMENTS_MODE: "fake" }]) assert.equal(browserPaymentMode(env), "x402", JSON.stringify(env));
});
