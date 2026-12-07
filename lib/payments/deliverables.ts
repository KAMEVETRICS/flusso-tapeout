import type { OrderStatus } from "./orders";

// A paid campaign's posts open once its loop has finished: published, held and refunded, or stopped
// because the publisher acted on its keeper (it paid, and keeps what was written). Agents
// (get_deliverables) and the web campaign page follow the same rule.
export const DELIVERABLE_STATUSES: ReadonlySet<OrderStatus> = new Set<OrderStatus>(["published", "held", "refunded", "stopped"]);
