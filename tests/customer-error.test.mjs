import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { customerError } from "../lib/payments/customer-error.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const INTERNAL = "HTTP request failed. URL: https://rpc.example/v2/SECRET";

test("customers never see the worker's own error text", () => {
  for (const status of ["paid", "generating", "checking", "publishing", "held", "a status added later"]) {
    assert.equal(customerError({ status, error: INTERNAL }), "something went wrong on Flusso's side. It is trying again, and refunds the fee if it can't finish within 24 hours.", status);
  }
  for (const status of ["failed", "refunded"]) {
    assert.equal(customerError({ status, error: INTERNAL }), "something went wrong on Flusso's side, and it could not finish the campaign within 24 hours.", status);
  }
});

test("customers see the messages written for them: the payment's, and why an order was stopped", () => {
  for (const status of ["quoted", "settling", "stopped"]) {
    assert.equal(customerError({ status, error: "the payment expired before it settled" }), "the payment expired before it settled", status);
  }
});

test("an order without an error has no message", () => {
  for (const status of ["quoted", "checking", "published", "refunded"]) assert.equal(customerError({ status, error: null }), null, status);
});

// The API routes and the MCP tools answer customers, so each must use customerError instead.
test("no API route or MCP tool sends an order's stored error as it is", () => {
  const files = ["app/api", "mcp"].flatMap((dir) => readdirSync(path.join(ROOT, dir), { recursive: true }).map((name) => path.join(ROOT, dir, String(name)))).filter((file) => file.endsWith(".ts"));
  assert.ok(files.length > 20, "the routes were found");
  for (const file of files) assert.doesNotMatch(readFileSync(file, "utf8"), /\border\.error\b/, path.relative(ROOT, file));
});
