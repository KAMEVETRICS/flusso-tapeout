import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { useTestDatabase } from "./helpers/test-database.mjs";

let database;
before(async () => {
  database = await useTestDatabase();
  await (await import("../lib/accounts/schema.ts")).ensureAccountSchema();
});
after(async () => { await database.close(); });

// The web app, the worker and the ops job all send from the operator wallet. Two of them picking the
// same pending nonce would replace each other's transactions, so one lock hands the nonces out.
test("the send lock lets one sender in at a time and hands out each nonce once", async () => {
  const { createSendLock } = await import("../lib/chain/send-lock.ts");
  const lock = createSendLock("0x00000000000000000000000000000000000000a1", { pollMs: 5 });
  const events = [];
  const send = (label, ms) => lock(async () => 5, async (nonce) => {
    events.push(`${label} starts with ${nonce}`);
    await sleep(ms);
    events.push(`${label} ends`);
    return label;
  });
  const results = await Promise.all([send("first", 40), send("second", 5)]);
  assert.deepEqual(results, ["first", "second"]);
  assert.deepEqual(events, ["first starts with 5", "first ends", "second starts with 6", "second ends"]);
});

test("a failed send frees its nonce, and the chain's pending count wins when it is ahead", async () => {
  const { createSendLock } = await import("../lib/chain/send-lock.ts");
  // A short wait: a failed send that kept the lock would make the next call give up.
  const lock = createSendLock("0x00000000000000000000000000000000000000b2", { pollMs: 5, waitMs: 500 });
  await assert.rejects(lock(async () => 3, async () => { throw new Error("replacement underpriced"); }), /underpriced/);
  assert.equal(await lock(async () => 3, async (nonce) => nonce), 3, "the failed send used nothing");
  assert.equal(await lock(async () => 3, async (nonce) => nonce), 4, "the lock remembers what it handed out");
  assert.equal(await lock(async () => 9, async (nonce) => nonce), 9, "a transaction sent elsewhere moved the chain ahead");
});

test("a lock left by a crashed process expires", async () => {
  const { createSendLock } = await import("../lib/chain/send-lock.ts");
  const address = "0x00000000000000000000000000000000000000c3";
  await database.sql`INSERT INTO chain_sender (address, holder, until, next_nonce) VALUES (${address.toLowerCase()}, 'crashed', now() - interval '1 second', 2)`;
  const lock = createSendLock(address, { pollMs: 5, waitMs: 200 });
  assert.equal(await lock(async () => 0, async (nonce) => nonce), 2);
  await database.sql`UPDATE chain_sender SET holder = 'busy', until = now() + interval '1 hour' WHERE address = ${address.toLowerCase()}`;
  await assert.rejects(lock(async () => 0, async (nonce) => nonce), /lock/);
});
