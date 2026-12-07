import assert from "node:assert/strict";
import test from "node:test";

import { BriefInputSchema, ProjectBriefSchema } from "../lib/schemas.ts";
import { quoteFee, quoteOrder } from "../lib/payments/pricing.ts";
import { mergeInferredBrief } from "../lib/discovery-helpers.ts";
import { agentBrief } from "../lib/agent/run-agent.ts";
import { deliveryNotesInstruction } from "../lib/delivery-notes.ts";

const base = { website: "https://example.com", goal: "Grow newsletter signups" };
const NOTES = "10 articles for the X package; 10 image slides across 5 TikTok carousels.";

test("each platform costs 5 USD₮0, except Instagram and TikTok at 7", () => {
  assert.deepEqual(quoteFee({ platforms: ["X"] }), { usdt: "5", atomic: 5_000_000n });
  assert.deepEqual(quoteFee({ platforms: ["TikTok"] }), { usdt: "7", atomic: 7_000_000n });
  assert.deepEqual(quoteFee({ platforms: ["Instagram"] }), { usdt: "7", atomic: 7_000_000n });
  assert.deepEqual(quoteFee({ platforms: ["X", "LinkedIn", "X"] }), { usdt: "10", atomic: 10_000_000n }, "a platform counts once");
  assert.deepEqual(
    quoteFee({ platforms: ["X", "LinkedIn", "Newsletter", "Discord", "Mirror", "Medium", "Instagram", "TikTok"] }),
    { usdt: "44", atomic: 44_000_000n },
    "six at 5 and two at 7"
  );
});

test("a publisher's first order adds a one-time 10 USD₮0 setup fee for its receipt site", () => {
  assert.deepEqual(quoteOrder({ platforms: ["X"] }, { setup: true }), { usdt: "15", atomic: 15_000_000n, campaignUsdt: "5", setupUsdt: "10" });
  assert.deepEqual(quoteOrder({ platforms: ["X", "TikTok"] }, { setup: false }), { usdt: "12", atomic: 12_000_000n, campaignUsdt: "12", setupUsdt: "0" });
});

test("delivery notes are optional, trimmed and at most 1000 characters", () => {
  assert.equal(BriefInputSchema.parse(base).deliveryNotes, "");
  assert.equal(BriefInputSchema.parse({ ...base, deliveryNotes: "  " + NOTES + "  " }).deliveryNotes, NOTES);
  assert.equal(BriefInputSchema.safeParse({ ...base, deliveryNotes: "a".repeat(1000) }).success, true);
  assert.equal(BriefInputSchema.safeParse({ ...base, deliveryNotes: "a".repeat(1001) }).success, false);
});

test("delivery notes survive discovery into the project brief", () => {
  const input = BriefInputSchema.parse({ ...base, brand: "Arc", industry: "Payments", audience: "Builders", tone: "Calm", deliveryNotes: NOTES });
  const { brief } = mergeInferredBrief(input, null);
  assert.equal(ProjectBriefSchema.parse(brief).deliveryNotes, NOTES);
  assert.equal(ProjectBriefSchema.parse({ ...brief, deliveryNotes: undefined }).deliveryNotes, "", "older packs without notes still parse");
});

test("the evidence agent is given the delivery notes", () => {
  const brief = { brand: "Arc", goal: "Grow signups", audience: "Builders", platforms: ["X"], deliveryNotes: NOTES, tone: "Calm" };
  assert.deepEqual(agentBrief(brief), { brand: "Arc", goal: "Grow signups", audience: "Builders", platforms: ["X"], deliveryNotes: NOTES });
});

test("the writer is told to follow delivery notes only when there are some, and never above the rules", () => {
  assert.equal(deliveryNotesInstruction(""), "");
  assert.equal(deliveryNotesInstruction("   "), "");
  const line = deliveryNotesInstruction(NOTES);
  assert.match(line, /projectBrief\.deliveryNotes/);
  assert.match(line, /selected platforms/);
  assert.match(line, /restrictions/);
});
