// The whole browser path to a paid campaign: the app's own sign-in and payment code and its real API
// routes, with a pretend wallet, an in-process database and the fake payment service. There is no
// network: a request to anything but these routes fails.
/* global Headers, Request */
import "./helpers/app-alias.mjs";
import assert from "node:assert/strict";
import process from "node:process";
import { after, before, test } from "node:test";
import { URL } from "node:url";
import { PRESETS } from "../lib/circuit/rule.ts";
import { browserWallet, TEST_PAYER } from "./helpers/browser-wallet.mjs";
import { useTestDatabase } from "./helpers/test-database.mjs";

const ORIGIN = "http://localhost:3207";
// Hardhat's public test key #3 stands in for the operator wallet, which receives payments.
process.env.OPERATOR_PRIVATE_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";
process.env.PUBLIC_BASE_URL = ORIGIN;
process.env.PAYMENTS_MODE = "fake";

const ROUTES = [
  [/^\/api\/auth\/(?:nonce|verify|me|logout)$/, (path) => `..${path.replace("/api/", "/app/api/")}/route.ts`],
  [/^\/api\/workspaces\/(?<id>[^/]+)\/(?<rest>publishers|campaigns)$/, (_path, { rest }) => `../app/api/workspaces/[id]/${rest}/route.ts`],
  [/^\/api\/campaigns\/quote$/, () => "../app/api/campaigns/quote/route.ts"],
  [/^\/api\/campaigns\/(?<id>[^/]+)\/(?<rest>pay|status)$/, (_path, { rest }) => `../app/api/campaigns/[id]/${rest}/route.ts`]
];

// Sends a page's request to the matching route and keeps its cookie, as a browser does.
function pageFetch() {
  let cookie = "";
  return async (path, { method = "GET", headers, body } = {}) => {
    const url = new URL(path, ORIGIN);
    for (const [pattern, file] of ROUTES) {
      const match = url.origin === ORIGIN ? pattern.exec(url.pathname) : null;
      if (!match) continue;
      const route = await import(file(url.pathname, match.groups ?? {}));
      const sent = new Headers(headers);
      if (cookie) sent.set("cookie", cookie);
      const response = await route[method](new Request(url, { method, headers: sent, body }), { params: Promise.resolve({ ...match.groups }) });
      const set = response.headers.get("set-cookie");
      if (set) cookie = set.split(";")[0];
      return response;
    }
    throw new Error("the page made an unexpected request: " + method + " " + path);
  };
}

const realFetch = globalThis.fetch;
let database;
before(async () => { database = await useTestDatabase(); });
after(async () => {
  globalThis.fetch = realFetch;
  delete globalThis.window;
  await database.close();
});

test("a browser wallet signs in, adds a publisher, gets a quote, pays it and sees the campaign paid", async () => {
  const { api } = await import("../lib/client/api.ts");
  const { signPayment } = await import("../lib/client/pay.ts");
  const { connectWallet, signInWithWallet } = await import("../lib/client/wallet.ts");
  const wallet = browserWallet();
  globalThis.window = { ethereum: wallet };
  globalThis.fetch = pageFetch();

  await assert.rejects(api("/api/auth/me"), (error) => error.status === 401);
  assert.equal(await signInWithWallet(), TEST_PAYER.address);
  const me = await api("/api/auth/me");
  assert.equal(me.wallet.toLowerCase(), TEST_PAYER.address.toLowerCase());
  const [workspace] = me.workspaces;
  assert.equal(workspace.role, "owner");

  // What the publisher and campaign forms send, including their empty optional fields.
  const { publisher } = await api(`/api/workspaces/${workspace.id}/publishers`, { body: { kind: "creator", name: "Test creator", website: "", xHandle: "" } });
  assert.deepEqual(publisher.limits, PRESETS.strict);
  const brief = { website: "https://www.allbirds.com", goal: "Grow newsletter signups", audience: "", platforms: ["X", "LinkedIn", "Newsletter", "Discord", "Mirror"], deliveryNotes: "" };
  const quote = await api("/api/campaigns/quote", { body: { workspaceId: workspace.id, publisherId: publisher.id, subject: "", brief } });
  assert.deepEqual([quote.usdt, quote.paymentMode, quote.requirements.amount], ["35", "x402", "35000000"]);

  // An unpaid campaign's own page can pay too, with the details its status sends.
  const unpaid = await api(`/api/campaigns/${quote.orderId}/status`);
  assert.deepEqual(unpaid.quote, { expired: false, requirements: quote.requirements, paymentMode: "x402" });
  const { client } = await connectWallet();
  const payment = await signPayment(client, unpaid.quote.requirements);
  const paid = await api(`/api/campaigns/${quote.orderId}/pay`, { body: { payment } });
  assert.equal(paid.status, "paid");
  assert.equal(wallet.asked("eth_sendTransaction"), null, "x402 only asks for a signature");

  const status = await api(`/api/campaigns/${quote.orderId}/status`);
  assert.deepEqual([status.status, status.subject, status.usdt, status.error], ["paid", "Test creator", "35", null]);
  assert.equal(status.payer.toLowerCase(), TEST_PAYER.address.toLowerCase());
  assert.deepEqual(status.checks, []);
  assert.equal(status.quote, null, "nothing left to pay");
  const { campaigns } = await api(`/api/workspaces/${workspace.id}/campaigns`);
  assert.deepEqual(campaigns.map((campaign) => [campaign.id, campaign.status, campaign.quoteExpired]), [[quote.orderId, "paid", false]]);

  // Paying the same quote again never charges twice.
  assert.equal((await api(`/api/campaigns/${quote.orderId}/pay`, { body: { payment } })).duplicate, true);
  const again = await signPayment(client, quote.requirements);
  await assert.rejects(api(`/api/campaigns/${quote.orderId}/pay`, { body: { payment: again } }), /already paid/);

  // Once a quote expires, its page has nothing to sign, the list says so, and it can't be paid.
  const late = await api("/api/campaigns/quote", { body: { workspaceId: workspace.id, publisherId: publisher.id, subject: "Late", brief } });
  const signedInTime = await signPayment(client, late.requirements);
  await database.sql`UPDATE campaign_orders SET created_at = now() - make_interval(mins => 16) WHERE id = ${late.orderId} OR id = ${quote.orderId}`;
  assert.deepEqual((await api(`/api/campaigns/${late.orderId}/status`)).quote, { expired: true });
  const listed = new Map((await api(`/api/workspaces/${workspace.id}/campaigns`)).campaigns.map((campaign) => [campaign.id, [campaign.status, campaign.quoteExpired]]));
  assert.deepEqual(listed.get(late.orderId), ["quoted", true]);
  assert.deepEqual(listed.get(quote.orderId), ["paid", false], "a paid campaign never shows as expired, however old it is");
  await assert.rejects(api(`/api/campaigns/${late.orderId}/pay`, { body: { payment: signedInTime } }), (error) => error.status === 410);
});

test("a signed-out browser cannot see the campaign or pay for it", async () => {
  const { api } = await import("../lib/client/api.ts");
  const [{ id }] = await database.sql`SELECT id FROM campaign_orders LIMIT 1`;
  globalThis.fetch = pageFetch(); // a new browser, signed out
  await assert.rejects(api(`/api/campaigns/${id}/status`), (error) => error.status === 401);
  await assert.rejects(api(`/api/campaigns/${id}/pay`, { body: { payment: {} } }), (error) => error.status === 401);
});
