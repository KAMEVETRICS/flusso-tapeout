/* global Request, ReadableStream, TextEncoder */
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";

import { MAX_JSON_BYTES, readJson } from "../lib/http.ts";

const post = (body, headers = {}) => new Request("http://localhost/api/x", { method: "POST", body, headers });
const status = (expected) => (error) => error.status === expected;

test("readJson parses a JSON body and refuses one that isn't JSON", async () => {
  assert.deepEqual(await readJson(post(JSON.stringify({ a: 1 }))), { a: 1 });
  await assert.rejects(readJson(post("not json")), status(400));
  await assert.rejects(readJson(post("")), status(400));
});

test("readJson refuses a body over the limit, declared or streamed", async () => {
  assert.equal(MAX_JSON_BYTES, 1_000_000, "the same limit as the MCP endpoint");
  const atLimit = JSON.stringify({ text: "a".repeat(MAX_JSON_BYTES - 11) });
  assert.equal(Buffer.byteLength(atLimit), MAX_JSON_BYTES);
  assert.equal((await readJson(post(atLimit))).text.length, MAX_JSON_BYTES - 11);
  await assert.rejects(readJson(post(JSON.stringify({ text: "a".repeat(MAX_JSON_BYTES) }))), status(413));
  // A body sent in chunks with no declared length is counted as it arrives.
  let sent = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (sent > 3 * MAX_JSON_BYTES) return controller.close();
      sent += 100_000;
      controller.enqueue(new TextEncoder().encode("a".repeat(100_000)));
    }
  });
  await assert.rejects(readJson(new Request("http://localhost/api/x", { method: "POST", body: stream, duplex: "half" })), status(413));
  assert.ok(sent < 2 * MAX_JSON_BYTES, "stops reading once past the limit");
  await assert.rejects(readJson(post("{}", { "content-length": String(MAX_JSON_BYTES + 1) })), status(413));
});
