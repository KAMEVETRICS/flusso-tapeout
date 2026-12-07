import assert from "node:assert/strict";
import test from "node:test";
import { runDailyOps } from "../lib/ops/daily.ts";

const OKB = 10n ** 18n;
const USDT = 10n ** 6n;
const OPERATOR = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const COLD = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";

function harness({ okb = 2n * OKB, usdt = 500n * USDT, config = {}, stuckRefunds = [], stuckPayments = 0 } = {}) {
  const alerts = [];
  const logs = [];
  const sends = [];
  const deps = {
    operator: OPERATOR,
    config: { okbMinBalance: OKB, usdtFloat: 200n * USDT, coldAddress: COLD, ...config },
    okbBalance: async () => okb,
    usdtBalance: async () => usdt,
    sendUsdt: async (to, amount) => { sends.push([to, amount]); return "0x" + "ab".repeat(32); },
    okbSpentYesterday: async () => 3n * OKB / 100n,
    stuckRefunds: async () => stuckRefunds,
    paymentsSettlingOverAnHour: async () => stuckPayments,
    alert: async (message) => alerts.push(message),
    log: (message) => logs.push(message)
  };
  return { deps, alerts, logs, sends };
}

test("a low OKB balance alerts the operator", async () => {
  const h = harness({ okb: OKB / 2n });
  await runDailyOps(h.deps);
  assert.equal(h.alerts.length, 1);
  assert.match(h.alerts[0], /0\.5 OKB/);
  assert.match(h.alerts[0], /below/);
});

test("USD₮0 above the float is swept to cold storage, and the float stays", async () => {
  const h = harness();
  const report = await runDailyOps(h.deps);
  assert.deepEqual(h.sends, [[COLD, 300n * USDT]]);
  assert.equal(report.swept, 300n * USDT);
  assert.ok(h.logs.some((line) => /swept 300 USD₮0/.test(line)));
});

test("nothing is swept at or below the float, or without a cold address", async () => {
  const below = harness({ usdt: 150n * USDT });
  await runDailyOps(below.deps);
  assert.deepEqual(below.sends, []);
  const noCold = harness({ config: { coldAddress: null } });
  await runDailyOps(noCold.deps);
  assert.deepEqual(noCold.sends, []);
  assert.ok(noCold.logs.some((line) => /COLD_ADDRESS/.test(line)));
});

test("a refund stuck mid-send and payments settling for over an hour alert a person", async () => {
  const h = harness({ stuckRefunds: ["order-7"], stuckPayments: 2 });
  await runDailyOps(h.deps);
  assert.ok(h.alerts.some((message) => message.includes("order-7") && /refund/.test(message)));
  assert.ok(h.alerts.some((message) => /2 payments/.test(message)));
});

test("yesterday's OKB spend is logged", async () => {
  const h = harness();
  await runDailyOps(h.deps);
  assert.ok(h.logs.some((line) => /yesterday: 0\.03 OKB/.test(line)));
});

test("a failed sweep alerts and does not stop the other checks", async () => {
  const h = harness();
  h.deps.sendUsdt = async () => { throw new Error("simulation reverted"); };
  await runDailyOps(h.deps);
  assert.ok(h.alerts.some((message) => /sweep/.test(message) && /simulation reverted/.test(message)));
  assert.ok(h.logs.some((line) => /yesterday/.test(line)));
});
