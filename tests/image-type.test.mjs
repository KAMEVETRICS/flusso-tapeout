import assert from "node:assert/strict";
import test from "node:test";

import { imageMimeType } from "../lib/image-provider.ts";

// Generated images are served from Flusso's own origin, so only plain raster types are accepted.
test("only PNG, JPEG and WebP images are accepted", () => {
  for (const type of ["image/png", "image/jpeg", "image/webp", "IMAGE/PNG"]) assert.equal(imageMimeType(type), type.toLowerCase());
  assert.equal(imageMimeType(""), "image/png", "no type given: PNG, as before");
  for (const type of ["text/html", "image/svg+xml", "application/xhtml+xml", "image/png; charset=utf-8", "text/html, image/png"]) {
    assert.throws(() => imageMimeType(type), /unsupported image type/, type);
  }
});
