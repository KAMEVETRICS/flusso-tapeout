import assert from "node:assert/strict";
import { test } from "node:test";
import { assessFacilitator } from "../lib/payments/facilitator-check.ts";

// The smoke test's x402 gate: it passes only when OKX's facilitator lists exact payments on X Layer and
// answers a deliberately invalid payment with a well-formed refusal.
const SUPPORTED = { status: 200, body: { code: "0", msg: "", data: { kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:196" }] } } };
const REFUSED = { status: 200, body: { code: "0", msg: "", data: { isValid: false, invalidReason: "invalid_signature" } } };

test("the OKX check passes only on a listed X Layer kind and a clean refusal", () => {
  assert.deepEqual(assessFacilitator(SUPPORTED, REFUSED), []);
  const problems = (supported, verify) => assessFacilitator(supported, verify).join(" | ");
  assert.match(problems({ error: "ENOTFOUND web3.okx.com" }, REFUSED), /could not be reached/);
  assert.match(problems({ status: 200, body: { code: "50113", msg: "Invalid sign" } }, REFUSED), /Invalid sign/);
  assert.match(problems({ status: 200, body: { code: "0", data: { kinds: [{ scheme: "exact", network: "eip155:1" }] } } }, REFUSED), /eip155:196/);
  assert.match(problems(SUPPORTED, { status: 200, body: { code: "0", data: { isValid: true } } }), /accepted a payment that cannot be valid/);
  assert.match(problems(SUPPORTED, { status: 200, body: { code: "0", data: { isValid: false, invalidReason: "unsupported_network" } } }), /unsupported_network/);
  assert.match(problems(SUPPORTED, { status: 502, body: null }), /HTTP 502/);
});
