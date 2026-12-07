import assert from "node:assert/strict";
import test from "node:test";
import { expandShortArticles } from "../lib/editorial-article-expansion.ts";

// A fake gate: an asset is short while its words are under 300.
const inspect = (assets) => assets.filter((a) => a.words < 300).map((a) => ({ assetId: a.id, code: "article-depth", message: "short" }));

test("only articles that are too short are sent for expansion, and the rest are kept as they are", async () => {
  const sent = [];
  const assets = [{ id: "a1", words: 120 }, { id: "a2", words: 500 }, { id: "a3", words: 90 }];
  const result = await expandShortArticles(assets, inspect, async (short) => {
    sent.push(short.map((a) => a.id));
    return short.map((a) => ({ ...a, words: 450 }));
  });
  assert.deepEqual(sent, [["a1", "a3"]]);
  assert.deepEqual(result, [{ id: "a1", words: 450 }, { id: "a2", words: 500 }, { id: "a3", words: 450 }]);
});

test("other gate issues are not sent for expansion", async () => {
  let calls = 0;
  const gate = () => [{ assetId: "a1", code: "article-structure", message: "no sections" }];
  const assets = [{ id: "a1", words: 10 }];
  assert.deepEqual(await expandShortArticles(assets, gate, async () => { calls++; return []; }), assets);
  assert.equal(calls, 0);
});

test("it tries at most twice, then hands back the latest assets for the gate to refuse", async () => {
  let calls = 0;
  const result = await expandShortArticles([{ id: "a1", words: 100 }], inspect, async (short) => {
    calls++;
    return short.map((a) => ({ ...a, words: a.words + 50 }));
  });
  assert.equal(calls, 2);
  assert.deepEqual(result, [{ id: "a1", words: 200 }]);
});

test("an expansion for an unknown or unrequested asset is ignored", async () => {
  const assets = [{ id: "a1", words: 100 }, { id: "a2", words: 400 }];
  const result = await expandShortArticles(assets, inspect, async () => [{ id: "a1", words: 400 }, { id: "a2", words: 1 }, { id: "zz", words: 999 }]);
  assert.deepEqual(result, [{ id: "a1", words: 400 }, { id: "a2", words: 400 }]);
});
