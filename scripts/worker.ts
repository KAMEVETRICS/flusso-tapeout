// The order worker (spec §6.12): every 5 seconds, settle any payment left unconfirmed, then take one
// due order and carry it as far as it goes. Run one or more: each order is leased to one worker.
//
//   npm run worker
import process from "node:process";
import { ensureAccountSchema } from "../lib/accounts/schema";
import { confirmSettlingOrders, liveProcessDeps } from "../lib/jobs/live-deps";
import { describeError, processOrder } from "../lib/jobs/process-order";
import { claimNextOrder, releaseOrder } from "../lib/jobs/queue";

const POLL_MS = 5_000;
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log("Flusso worker: stopping after the current order.");
    stopping = true;
  });
}

await ensureAccountSchema();
const deps = liveProcessDeps();
console.log("Flusso worker started.");

while (!stopping) {
  let worked = false;
  // A failed settlement check must not keep paid orders (and their refunds) waiting.
  try {
    await confirmSettlingOrders();
  } catch (error) {
    console.error("Flusso worker: settlement check failed: " + describeError(error));
  }
  try {
    const claim = await claimNextOrder();
    if (claim) {
      worked = true;
      try {
        console.log("Flusso worker: processing order " + claim.id);
        await processOrder(claim.id, deps);
      } finally {
        await releaseOrder(claim.id, claim.token);
      }
    }
  } catch (error) {
    console.error("Flusso worker: tick failed: " + (error instanceof Error ? error.stack ?? error.message : String(error)));
  }
  if (!worked && !stopping) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}
console.log("Flusso worker stopped.");
