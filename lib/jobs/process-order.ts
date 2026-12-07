// One paid campaign, from payment to receipt (spec §6.10, §6.12): paid → generating → checking, then
// publishing → published when the rule approves it, or held → refunded when it holds. Each step is
// safe to run again, so a restarted worker carries on where the order stands. Failures retry after
// 1, 5, 15 and 60 minutes, then hourly; after 24 hours the fee is refunded and a person is alerted,
// except for an approved campaign whose receipt will not publish: it stops for a person, unrefunded.
import type { Address, Hash } from "viem";
import { KeeperInterferenceError, LoopInvariantError, type LoopOutcome } from "../loop/run-loop";
import type { OrderRecord, OrderStatus } from "../payments/orders";
import type { DeliveryPack } from "../schemas";

export type ProcessDeps = {
  orders: {
    load(id: string): Promise<OrderRecord>;
    setStatus(id: string, status: OrderStatus, patch?: Partial<OrderRecord>): Promise<void>;
    scheduleRetry(id: string, error: string, now: Date): Promise<void>;
  };
  // Generates the campaign once; afterwards returns the saved campaign as the loop last left it.
  generate(order: OrderRecord): Promise<{ pack: DeliveryPack }>;
  keeperOf(publisherId: string): Promise<Address | null>;
  onboard(publisherId: string): Promise<void>;
  loop(order: OrderRecord, pack: DeliveryPack): Promise<LoopOutcome>;
  // Makes the approved campaign's images and saves them with it; an image that fails is recorded on its brief.
  renderImages(order: OrderRecord, pack: DeliveryPack): Promise<void>;
  // Opens the site if needed, writes the receipt and the index; returns the receipt URL.
  publish(order: OrderRecord, outcome: LoopOutcome): Promise<string>;
  refund(orderId: string): Promise<Hash>;
  // Always logs; also posts to ALERT_WEBHOOK_URL when it is set.
  alert(message: string): Promise<void>;
  now(): Date;
};

const RETRY_MINUTES = [1, 5, 15, 60];
export const GIVE_UP_HOURS = 24;
// The statuses the worker acts on. "failed" stays here until its refund has gone out.
export const WORKING_STATUSES: OrderStatus[] = ["paid", "generating", "checking", "publishing", "held", "failed"];

export function retryDelayMs(attempts: number): number {
  return RETRY_MINUTES[Math.min(attempts, RETRY_MINUTES.length - 1)] * 60_000;
}

// Alerts leave the server, and viem's errors include the RPC address, whose path or query can be a
// key. Every address keeps only its host.
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))
  .replace(/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/?#]*@)?([^\s/?#"'`<>()]+)[^\s"'`<>()]*/gi, "$1$2");
export { describe as describeError };

async function refund(order: OrderRecord, deps: ProcessDeps) {
  const refundTx = await deps.refund(order.id);
  await deps.orders.setStatus(order.id, "refunded", { refundTx });
}

// The publisher's own wallet acted on its keeper, so its HOLD or failure is not Flusso's verdict and
// earns no automatic refund. The order stops where it is, its posts open to the workspace, and a
// person decides whether a refund is owed.
async function stop(order: OrderRecord, error: KeeperInterferenceError, deps: ProcessDeps) {
  await deps.orders.setStatus(order.id, "stopped", { error: error.message });
  await deps.alert(`Order ${order.id} was stopped without a refund: ${error.message}. Its posts are open to the workspace. Refund by hand if the publisher did not mean to interfere.`);
}

async function fail(order: OrderRecord, error: unknown, deps: ProcessDeps) {
  const message = describe(error);
  const now = deps.now();
  const firstFailure = order.firstFailureAt ?? now;
  if (now.getTime() - firstFailure.getTime() >= GIVE_UP_HOURS * 3_600_000 && order.status === "publishing") {
    // The circuit approved the campaign, so the customer has its posts; and the publisher can write to
    // the receipt's directory itself (spec 6.7), so an automatic refund would pay it to break the upload.
    await deps.orders.setStatus(order.id, "stopped", { error: message });
    await deps.alert(`Order ${order.id} was approved by its rule, but its receipt could not be published for 24 hours: ${message}. It is stopped with no automatic refund; its posts are open to the workspace. Fix the cause and set it back to publishing, or refund by hand.`);
    return;
  }
  if (now.getTime() - firstFailure.getTime() >= GIVE_UP_HOURS * 3_600_000) {
    await deps.alert(`Order ${order.id} has failed for 24 hours and is being refunded: ${message}`);
    await deps.orders.setStatus(order.id, "failed", { error: message });
    try {
      await refund({ ...order, status: "failed" }, deps);
    } catch (refundError) {
      await deps.alert(`The refund of order ${order.id} failed and will be retried: ${describe(refundError)}`);
      await deps.orders.scheduleRetry(order.id, describe(refundError), now);
    }
    return;
  }
  // A broken invariant will not fix itself; someone should look before the 24 hours are up.
  if (error instanceof LoopInvariantError) await deps.alert(`Order ${order.id} needs a person: ${message}`);
  await deps.orders.scheduleRetry(order.id, message, now);
}

export async function processOrder(orderId: string, deps: ProcessDeps): Promise<void> {
  const order = await deps.orders.load(orderId);
  if (!WORKING_STATUSES.includes(order.status)) return;
  try {
    if (order.status === "held" || order.status === "failed") return await refund(order, deps);

    let status = order.status;
    if (status === "paid") {
      await deps.orders.setStatus(orderId, "generating");
      status = "generating";
    }
    const { pack } = await deps.generate(order);
    if (status === "generating") {
      await deps.orders.setStatus(orderId, "checking");
      status = "checking";
    }
    if (!(await deps.keeperOf(order.publisherId))) await deps.onboard(order.publisherId);
    // On a restart the loop reconciles with the chain first, so it never repeats a check.
    const outcome = await deps.loop(order, pack);
    if (outcome.result === "held") {
      await deps.orders.setStatus(orderId, "held");
      return await refund(order, deps);
    }
    if (status !== "publishing") await deps.orders.setStatus(orderId, "publishing");
    await deps.renderImages(order, outcome.pack);
    const receiptUrl = await deps.publish(order, outcome);
    await deps.orders.setStatus(orderId, "published", { receiptUrl, error: null });
  } catch (error) {
    if (error instanceof KeeperInterferenceError) return await stop(order, error, deps);
    await fail(await deps.orders.load(orderId), error, deps);
  }
}
