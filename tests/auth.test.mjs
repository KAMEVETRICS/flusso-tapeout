/* global Request */
import assert from "node:assert/strict";
import test from "node:test";
import { createPublicClient, custom } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { xLayer } from "viem/chains";
import { buildLoginMessage, verifyLogin } from "../lib/auth/siwe.ts";
import { clearedSessionCookie, createSession, endSession, memorySessionStore, SESSION_COOKIE, SESSION_DAYS, sessionCookie, sessionWallet } from "../lib/auth/session.ts";
import { HttpError } from "../lib/http.ts";

// Hardhat's public test keys: never funded on X Layer.
const wallet = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const other = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const DOMAIN = "flusso.example";
const NONCE = "abcdef1234567890";

// No chain in tests: a plain wallet's signature is checked by recovery; a contract-wallet check
// (eth_call to the ERC-6492 validator) answers "not valid".
const rpcCalls = [];
const client = createPublicClient({
  chain: xLayer,
  transport: custom({ async request({ method }) { rpcCalls.push(method); if (method === "eth_call") return "0x" + "0".repeat(64); throw new Error("no " + method + " in tests"); } })
});
const openNonces = (...valid) => {
  const open = new Set(valid);
  return async (nonce) => open.delete(nonce);
};
async function signedLogin({ domain = DOMAIN, nonce = NONCE, issuedAt = new Date(), signer = wallet } = {}) {
  const message = buildLoginMessage({ address: wallet.address, nonce, domain, uri: "https://" + domain, issuedAt });
  return { message, signature: await signer.signMessage({ message }) };
}
const login = (signed, consumeNonce = openNonces(NONCE)) => verifyLogin({ ...signed, expectedDomain: DOMAIN, consumeNonce, client });

test("a signed SIWE message verifies and returns the wallet", async () => {
  const signed = await signedLogin();
  assert.match(signed.message, /^flusso\.example wants you to sign in with your Ethereum account:/);
  assert.match(signed.message, /Sign in to Flusso\./);
  assert.match(signed.message, /Chain ID: 196/);
  rpcCalls.length = 0;
  assert.equal(await login(signed), wallet.address);
  assert.deepEqual(rpcCalls, [], "a plain wallet needs no RPC call");
});

test("a wrong domain fails", async () => {
  assert.equal(await login(await signedLogin({ domain: "evil.example" })), null);
});

test("a reused nonce fails", async () => {
  const consume = openNonces(NONCE);
  const signed = await signedLogin();
  assert.equal(await login(signed, consume), wallet.address);
  assert.equal(await login(signed, consume), null);
});

test("an expired login message fails", async () => {
  assert.equal(await login(await signedLogin({ issuedAt: new Date(Date.now() - 60 * 60 * 1000) })), null);
});

test("a signature from another wallet fails, and does not use up the nonce", async () => {
  const consume = openNonces(NONCE);
  assert.equal(await login(await signedLogin({ signer: other }), consume), null);
  assert.equal(await login(await signedLogin(), consume), wallet.address, "the nonce is still open");
});

test("a message that is not a SIWE login fails", async () => {
  const signature = await wallet.signMessage({ message: "hello" });
  assert.equal(await verifyLogin({ message: "hello", signature, expectedDomain: DOMAIN, consumeNonce: openNonces(NONCE), client }), null);
});

test("sessions store only a hash of the token, and an expired session is rejected", async () => {
  const store = memorySessionStore();
  let now = new Date("2026-11-27T12:00:00.000Z");
  const deps = { store, now: () => now };
  const { token, expiresAt } = await createSession(wallet.address, deps);
  assert.equal(expiresAt.getTime() - now.getTime(), SESSION_DAYS * 86_400_000);
  assert.equal(JSON.stringify([...store.rows.entries()]).includes(token), false);
  const request = new Request("https://flusso.example/api/me", { headers: { cookie: "theme=dark; " + SESSION_COOKIE + "=" + token } });
  assert.equal(await sessionWallet(request, deps), wallet.address);
  now = new Date(expiresAt.getTime() + 1);
  assert.equal(await sessionWallet(request, deps), null);
  assert.equal(await sessionWallet(new Request("https://flusso.example/api/me"), deps), null, "no cookie, no session");
  assert.equal(await sessionWallet(new Request("https://flusso.example/api/me", { headers: { cookie: SESSION_COOKIE + "=forged" } }), deps), null);
});

test("ending a session removes it", async () => {
  const store = memorySessionStore();
  const deps = { store, now: () => new Date() };
  const { token } = await createSession(wallet.address, deps);
  const request = new Request("https://flusso.example/api/auth/logout", { headers: { cookie: SESSION_COOKIE + "=" + token } });
  await endSession(request, deps);
  assert.equal(await sessionWallet(request, deps), null);
});

test("the session cookie is HttpOnly, Secure and SameSite=Lax", () => {
  const cookie = sessionCookie("tok", new Date(Date.now() + SESSION_DAYS * 86_400_000));
  assert.match(cookie, /^flusso_session=tok; /);
  for (const part of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=2592000"]) assert.ok(cookie.split("; ").includes(part), part);
  assert.match(clearedSessionCookie(), /^flusso_session=; .*Max-Age=0/);
});

test("HttpError carries its status", () => {
  const error = new HttpError(401, "Sign in first.");
  assert.ok(error instanceof Error);
  assert.deepEqual([error.status, error.message], [401, "Sign in first."]);
});
