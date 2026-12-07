import assert from "node:assert/strict";
import test from "node:test";

import { BriefInputSchema } from "../lib/schemas.ts";

// A paid campaign's fee is fixed, so the brief that drives its model calls has to be bounded.
const base = { website: "https://example.com", goal: "Grow newsletter signups" };
const ok = (extra) => BriefInputSchema.safeParse({ ...base, ...extra }).success;
const long = (count) => "a".repeat(count);

test("brief text fields are accepted up to their limits and refused past them", () => {
  const limits = { goal: 500, brand: 120, industry: 120, audience: 300, tone: 200, docs: 5000, restrictions: 2000 };
  for (const [field, max] of Object.entries(limits)) {
    assert.equal(ok({ [field]: long(max) }), true, field + " at " + max);
    assert.equal(ok({ [field]: long(max + 1) }), false, field + " past " + max);
  }
});

test("competitors are limited in number and length", () => {
  assert.equal(ok({ competitors: Array.from({ length: 10 }, (_, i) => "rival-" + i) }), true);
  assert.equal(ok({ competitors: Array.from({ length: 11 }, (_, i) => "rival-" + i) }), false);
  assert.equal(ok({ competitors: [long(200)] }), true);
  assert.equal(ok({ competitors: [long(201)] }), false);
});

test("the brief's website must be an http(s) address", () => {
  assert.equal(ok({ website: "http://example.com" }), true);
  for (const website of ["ftp://example.com", "mailto:team@example.com", "javascript:alert(1)", "data:text/html,hi"]) {
    assert.equal(ok({ website }), false, website);
  }
});
