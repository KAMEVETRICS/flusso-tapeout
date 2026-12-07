# Integration notes (day-1 checks, 26–27 Nov 2026)

Sources:
- the read-only on-chain check `scripts/check-usdt.ts`;
- OKX's official x402 code in the public GitHub repo `okx/payments`: TypeScript `app-x402-core` and `app-x402-evm`, and Go `x402/mcp`;
- live requests made from the development PC.

OKX's own sites (`web3.okx.com`, `www.okx.com`) do not resolve or connect from the development PC, so
the API shape below comes from OKX's official client code. Live calls run from the server, using
`scripts/check-okx-facilitator.ts`.

## 1. OKX x402 facilitator: OK by OKX's official client; live call BLOCKED from the dev PC

- Base URL `https://web3.okx.com`. Endpoints:
  - `GET /api/v6/pay/x402/supported`
  - `POST /api/v6/pay/x402/verify`
  - `POST /api/v6/pay/x402/settle`
  - `POST /api/v6/pay/x402/verify-signature`
  - `GET /api/v6/pay/x402/settle/status?txHash=…`
- Auth headers on every request:
  - `OK-ACCESS-KEY`
  - `OK-ACCESS-SIGN` = base64(HMAC-SHA256(secret, timestamp + method + path + body))
  - `OK-ACCESS-TIMESTAMP` (ISO 8601)
  - `OK-ACCESS-PASSPHRASE`
  - `Content-Type: application/json`

  OKX's client sends no project-ID header, so `OKX_PROJECT_ID` is kept but not sent.
- Request body for verify and settle: `{ "x402Version": 2, "paymentPayload": PaymentPayload, "paymentRequirements": PaymentRequirements }`.
  Settle also accepts `"syncSettle": true`, which makes the facilitator wait for on-chain confirmation
  and return `status: "success"`. Flusso uses `syncSettle: true`, so a campaign starts only after the
  payment is on-chain.
- Responses are wrapped in `{ code, data, msg }`. The payload is `data`:
  - `VerifyResponse` = `{ isValid, invalidReason?, invalidMessage?, payer? }`
  - `SettleResponse` = `{ success, status?: "pending" | "success" | "timeout", errorReason?, errorMessage?, payer?, transaction, network, amount? }`
- Supported on X Layer (`okx/payments` `app-x402-evm` README): network `eip155:196`, asset **USDT0**,
  `exact` scheme, transfer method **EIP-3009** by default.
- **Live check BLOCKED from the dev PC.** Calling `scripts/check-okx-facilitator.ts` here gave a
  connection timeout, then a DNS failure. Task 28's smoke test runs it on the server, which also
  confirms the API key works.

## 2. x402 version 2 types (OK)

```ts
PaymentRequirements = { scheme: "exact"; network: "eip155:196"; asset: Address; amount: string /* atomic */; payTo: Address; maxTimeoutSeconds: number; extra: { name: "USD₮0"; version: "1" } }
PaymentRequired     = { x402Version: 2; error?: string; resource: { url: string; description?: string; mimeType?: string }; accepts: PaymentRequirements[] }
PaymentPayload      = { x402Version: 2; resource?: {...}; accepted: PaymentRequirements; payload: { signature: Hex; authorization: { from: Address; to: Address; value: string; validAfter: string; validBefore: string; nonce: Hex } } }
```

OKX's client signs `validAfter = now − 5` and `validBefore = now + maxTimeoutSeconds`, with a random
32-byte nonce, as EIP-712 `TransferWithAuthorization` over the token's domain.

**What changes from the plan:** the plan's Task 22 type used v1 field names (`maxAmountRequired`,
`resource`, `description` inside the requirements). Version 2 uses `amount`, and the resource lives in
`PaymentRequired`. Tasks 22, 25 and 27 use the v2 shapes above.

## 3. X Layer USDT (USD₮0) supports EIP-3009 (OK)

`scripts/check-usdt.ts`, run against the implementation `0x1ec7…b6a3` behind the proxy
`0x779ded0c9e1022225f8e0630b35a9b54be713736`:
- name `USD₮0`, symbol `USD₮0`, decimals **6**;
- `version()` and `eip712Domain()` revert. The domain was recovered from `DOMAIN_SEPARATOR`
  `0xd591…599d`: **name `USD₮0`, version `1`**, chainId 196, verifyingContract = the token;
- `transferWithAuthorization` is present in both the v,r,s form (`0xe3ee160e`) and the `bytes` form (`0xcf092995`);
- `receiveWithAuthorization`, `authorizationState` and `permit` are present.

So payers sign once, need no OKB, and the facilitator pays the gas.

## 4. x402 inside MCP tool calls (OK; convention from `okx/payments` `go/x402/mcp`, which follows the x402 spec)

- The client sends the `PaymentPayload` in the tool call request's **`_meta["x402/payment"]`**.
- If no valid payment is attached, the tool **returns** a result with `isError: true`, `structuredContent`
  set to a `PaymentRequired` object, and `content[0].text` set to the same JSON. It is not a JSON-RPC error.
- After settling, the tool result carries the `SettleResponse` in **`_meta["x402/payment-response"]`**.
- OKX's wrapper verifies, runs the tool, then settles. Flusso's `create_campaign` verifies and settles
  **before** starting the campaign (spec: payment before work), then returns the campaign ID with the
  payment response.

**What changes from the plan:** Task 27 uses `_meta["x402/payment"]` instead of a `payment` tool argument.

## 5. Internet Archive "Save Page Now": FALLBACK to authenticated requests

- An anonymous `GET https://web.archive.org/save/https://example.com` from the dev PC got
  **`429 TOO MANY REQUESTS`** immediately (headers `X-RL: 0`, `X-location: save-sync`). This connection
  shares its public address with many other users, so anonymous saving is rate-limited before we start.
- **Fallback (chosen):** the authenticated SPN2 API, using archive.org S3-style keys in
  `ARCHIVE_ACCESS_KEY` and `ARCHIVE_SECRET_KEY`:
  1. `POST https://web.archive.org/save` with `Authorization: LOW <access>:<secret>`,
     `Accept: application/json` and the body `url=<url>`, which returns `{ job_id }`.
  2. Poll `GET https://web.archive.org/save/status/<job_id>` until `status: "success"`.
  3. The snapshot is `https://web.archive.org/web/<timestamp>/<original_url>`.

  This runs in the background on the server. Verify it once the keys exist; free keys come from an
  archive.org account.
- Without keys, or when archiving fails, receipts keep the section hash and say the snapshot is missing
  (spec §6.5). Nothing else depends on archiving.
