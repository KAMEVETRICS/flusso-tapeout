import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { zodResponseFormat } from "openai/helpers/zod";

const LIB = fileURLToPath(new URL("../lib/", import.meta.url));
const files = readdirSync(LIB, { recursive: true }).map(String).filter((name) => name.endsWith(".ts"))
  .map((name) => ({ name, file: path.join(LIB, name), text: readFileSync(path.join(LIB, name), "utf8") }));

// Found in the code, so a new format written the same way is checked too.
const USES = /(?:\bschema:\s*|runSharedStage\("[a-z]+",\s*|\bstep\("[a-z]+",\s*)([A-Z]\w*Schema)\b/g;
const formats = [...new Set(files.flatMap(({ text }) => [...text.matchAll(USES)].map(([, name]) => name)))].sort();

// A format the API can't accept, such as one with a field that is optional but not nullable, fails
// before the model is asked. With one bad post format, no campaign could be written.
test("every format a model must answer in can be sent to it", async () => {
  assert.ok(formats.length >= 19, "found only " + formats.length + " formats");
  const problems = [];
  for (const name of formats) {
    const home = files.find(({ text }) => new RegExp("^(?:export )?const " + name + "\\b", "m").test(text));
    assert.ok(home, name + " was not found in lib/");
    const schema = (await import(pathToFileURL(home.file).href))[name];
    assert.ok(schema, "export " + name + " from lib/" + home.name + " so this test can check it");
    try {
      zodResponseFormat(schema, "answer");
    } catch (error) {
      problems.push(name + ": " + error.message.split(" See:")[0]);
    }
  }
  assert.deepEqual(problems, []);
});

test("models are only called through completeStructured, so no format is missed", () => {
  const callers = files.filter(({ text }) => /zodResponseFormat|chat\.completions\./.test(text)).map(({ name }) => name.replace(/\\/g, "/"));
  assert.deepEqual(callers, ["openrouter.ts"]);
});
