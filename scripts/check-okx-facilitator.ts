// Day-1 check (plan Task 2): can we reach OKX's x402 facilitator with our API key, what does it
// support, and what does a deliberately invalid verify return? Sends no money.
// Run where web3.okx.com resolves (it does not from the development PC; run it on the server):
//   node --env-file-if-exists=.env.local --experimental-strip-types --no-warnings --import ./tests/resolve-ts.mjs scripts/check-okx-facilitator.ts
// Never prints the credentials. Exits non-zero unless the facilitator is ready (lib/payments/facilitator-check.ts),
// so deploy/smoke-test.sh can gate an x402 launch on it.
import { createHmac } from "node:crypto";
import process from "node:process";
import { assessFacilitator, type FacilitatorAnswer } from "../lib/payments/facilitator-check";

const BASE = process.env.OKX_BASE_URL || "https://web3.okx.com";
const key = process.env.OKX_API_KEY ?? "";
const secret = process.env.OKX_SECRET_KEY ?? "";
const passphrase = process.env.OKX_PASSPHRASE ?? "";
if (!key || !secret || !passphrase) throw new Error("Set OKX_API_KEY, OKX_SECRET_KEY and OKX_PASSPHRASE in .env.local");

// OKX REST auth (as in okx/payments OKXFacilitatorClient): base64(HMAC-SHA256(secret, timestamp + method + path + body)).
function headers(method: string, path: string, body = "") {
  const timestamp = new Date().toISOString();
  const sign = createHmac("sha256", secret).update(timestamp + method + path + body).digest("base64");
  return { "Content-Type": "application/json", "OK-ACCESS-KEY": key, "OK-ACCESS-SIGN": sign, "OK-ACCESS-TIMESTAMP": timestamp, "OK-ACCESS-PASSPHRASE": passphrase };
}

async function call(method: "GET" | "POST", path: string, bodyObject?: unknown): Promise<FacilitatorAnswer> {
  const body = bodyObject === undefined ? "" : JSON.stringify(bodyObject);
  try {
    const response = await fetch(BASE + path, { method, headers: headers(method, path, body), body: body || undefined });
    const text = await response.text();
    console.log(method, path, "->", response.status, text.slice(0, 2000));
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: assessFacilitator reports it.
    }
    return { status: response.status, body: parsed };
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    console.log(method, path, "-> network error", cause ?? String(error));
    return { error: cause ?? String(error) };
  }
}

const requirements = {
  scheme: "exact",
  network: "eip155:196",
  asset: "0x779ded0c9e1022225f8e0630b35a9b54be713736",
  amount: "1000000",
  payTo: "0x000000000000000000000000000000000000dEaD",
  maxTimeoutSeconds: 300,
  extra: { name: "USD₮0", version: "1" }
};
// Deliberately invalid: a zero signature that cannot verify.
const invalidPayload = {
  x402Version: 2,
  accepted: requirements,
  payload: {
    signature: "0x" + "00".repeat(65),
    authorization: { from: "0x000000000000000000000000000000000000dEaD", to: requirements.payTo, value: requirements.amount, validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 300), nonce: "0x" + "11".repeat(32) }
  }
};

const supported = await call("GET", "/api/v6/pay/x402/supported");
const verified = await call("POST", "/api/v6/pay/x402/verify", { x402Version: 2, paymentPayload: invalidPayload, paymentRequirements: requirements });
const problems = assessFacilitator(supported, verified);
for (const problem of problems) console.error("NOT READY: " + problem);
if (!problems.length) console.log("READY: OKX's facilitator lists exact payments on X Layer and refuses an invalid payment cleanly.");
process.exit(problems.length ? 1 : 0);
