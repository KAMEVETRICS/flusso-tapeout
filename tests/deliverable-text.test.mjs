import assert from "node:assert/strict";
import test from "node:test";
import { postImages } from "../lib/deliverable-text.ts";

const brief = (id, assetId, status) => ({ id, assetId, status, altText: "Alt for " + id });

test("a post's images are its briefs that were made into images", () => {
  const pack = { visualBriefs: [brief("visual-1", "asset-1", "generated"), brief("visual-2", "asset-1", "planned"), brief("visual-3", "asset-2", "generated"), brief("visual-4", "asset-1", "failed")] };
  assert.deepEqual(postImages(pack, "asset-1"), [{ id: "visual-1", altText: "Alt for visual-1" }]);
  assert.deepEqual(postImages(pack, "asset-3"), []);
});
