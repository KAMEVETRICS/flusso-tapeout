import assert from "node:assert/strict";
import test from "node:test";
import { createWalletClient, custom, recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { xLayer } from "viem/chains";
import { requireSignedInWallet, signPayment, TRANSFER_WITH_AUTHORIZATION_TYPES } from "../lib/client/pay.ts";

// Hardhat's public test key #4: a local account signs without any RPC.
const payer = privateKeyToAccount("0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a");
const wallet = createWalletClient({ account: payer, chain: xLayer, transport: custom({ async request({ method }) { throw new Error("no RPC in tests: " + method); } }) });
const REQUIREMENTS = {
  scheme: "exact",
  network: "eip155:196",
  asset: "0x779Ded0c9e1022225f8E0630b35a9b54bE713736",
  amount: "30000000",
  payTo: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
  maxTimeoutSeconds: 300,
  extra: { name: "USD₮0", version: "1" }
};

test("signPayment produces an authorization that recovers to the payer, for the required value and payTo", async () => {
  const now = Date.parse("2026-11-27T12:00:00.000Z");
  const payment = await signPayment(wallet, REQUIREMENTS, now);
  const { authorization, signature } = payment.payload;
  assert.equal(payment.x402Version, 2);
  assert.deepEqual(payment.accepted, REQUIREMENTS);
  assert.deepEqual([authorization.from, authorization.to, authorization.value], [payer.address, REQUIREMENTS.payTo, "30000000"]);
  assert.equal(authorization.validAfter, String(now / 1000 - 60));
  assert.equal(authorization.validBefore, String(now / 1000 + 300));
  assert.match(authorization.nonce, /^0x[0-9a-f]{64}$/);

  const signer = await recoverTypedDataAddress({
    domain: { name: "USD₮0", version: "1", chainId: 196, verifyingContract: REQUIREMENTS.asset },
    types: TRANSFER_WITH_AUTHORIZATION_TYPES,
    primaryType: "TransferWithAuthorization",
    message: { ...authorization, value: 30_000_000n, validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore) },
    signature
  });
  assert.equal(signer, payer.address);
});

test("every payment gets a fresh nonce", async () => {
  const a = await signPayment(wallet, REQUIREMENTS);
  const b = await signPayment(wallet, REQUIREMENTS);
  assert.notEqual(a.payload.authorization.nonce, b.payload.authorization.nonce);
});

test("a requirement for another network or scheme is refused before signing", async () => {
  await assert.rejects(signPayment(wallet, { ...REQUIREMENTS, network: "eip155:1" }), /X Layer/);
  await assert.rejects(signPayment(wallet, { ...REQUIREMENTS, scheme: "upto" }), /exact/);
});

test("a transfer is stopped before it is sent from any wallet but the signed-in one", () => {
  assert.doesNotThrow(() => requireSignedInWallet(payer.address, payer.address.toLowerCase()));
  assert.throws(() => requireSignedInWallet(payer.address, "0x90F79bf6EB2c4f870365E785982E1f101E93b906"), /0x90F79bf6EB2c4f870365E785982E1f101E93b906/);
});
