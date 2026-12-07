import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { decodeFunctionData, erc20Abi, recoverTypedDataAddress } from "viem";
import { sendTransferPayment, signPayment, TRANSFER_WITH_AUTHORIZATION_TYPES } from "../lib/client/pay.ts";
import { connectWallet } from "../lib/client/wallet.ts";
import { browserWallet, TEST_PAYER } from "./helpers/browser-wallet.mjs";

const REQUIREMENTS = {
  scheme: "exact",
  network: "eip155:196",
  asset: "0x779Ded0c9e1022225f8E0630b35a9b54bE713736",
  amount: "45000000",
  payTo: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
  maxTimeoutSeconds: 300,
  extra: { name: "USD₮0", version: "1" }
};

afterEach(() => { delete globalThis.window; });

// These go through connectWallet, as the Pay button does, rather than a connection made by the test.
test("a connected wallet signs the payment with the account it shared", async () => {
  const wallet = browserWallet();
  globalThis.window = { ethereum: wallet };
  const { client, address } = await connectWallet();
  assert.equal(address, TEST_PAYER.address);

  const { authorization, signature } = (await signPayment(client, REQUIREMENTS)).payload;
  assert.equal(wallet.asked("eth_signTypedData_v4")[0].toLowerCase(), TEST_PAYER.address.toLowerCase());
  assert.deepEqual([authorization.from, authorization.to, authorization.value], [TEST_PAYER.address, REQUIREMENTS.payTo, "45000000"]);
  const signer = await recoverTypedDataAddress({
    domain: { name: "USD₮0", version: "1", chainId: 196, verifyingContract: REQUIREMENTS.asset },
    types: TRANSFER_WITH_AUTHORIZATION_TYPES,
    primaryType: "TransferWithAuthorization",
    message: { ...authorization, value: 45_000_000n, validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore) },
    signature
  });
  assert.equal(signer, TEST_PAYER.address);
  assert.equal(wallet.asked("eth_sendTransaction"), null, "signing sends nothing");
});

test("under the transfer fallback, a connected wallet sends exactly the fee from the account it shared", async () => {
  const wallet = browserWallet();
  globalThis.window = { ethereum: wallet };
  const { client } = await connectWallet();
  const payment = await sendTransferPayment(client, REQUIREMENTS);
  const [sent] = wallet.asked("eth_sendTransaction");
  assert.equal(sent.from.toLowerCase(), TEST_PAYER.address.toLowerCase());
  assert.equal(sent.to.toLowerCase(), REQUIREMENTS.asset.toLowerCase());
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: sent.data }), { functionName: "transfer", args: [REQUIREMENTS.payTo, 45_000_000n] });
  assert.equal(payment.payload.transaction, wallet.transactionHash);
});

test("a wallet on another network is moved to X Layer before it signs, and X Layer is added if it is missing", async () => {
  for (const knowsXLayer of [true, false]) {
    const wallet = browserWallet({ chainId: 1, knowsXLayer });
    globalThis.window = { ethereum: wallet };
    const { client } = await connectWallet();
    assert.equal(wallet.chainId, 196);
    assert.equal(wallet.asked("wallet_addEthereumChain") !== null, !knowsXLayer);
    await signPayment(client, REQUIREMENTS);
    assert.ok(wallet.asked("eth_signTypedData_v4"));
  }
});

test("OKX Wallet is used first, and having no wallet gives a clear message", async () => {
  const okx = browserWallet();
  const other = browserWallet();
  globalThis.window = { okxwallet: okx, ethereum: other };
  await connectWallet();
  assert.ok(okx.asked("eth_requestAccounts"));
  assert.equal(other.asked("eth_requestAccounts"), null);
  globalThis.window = {};
  await assert.rejects(connectWallet(), /No wallet found/);
});
