// Lets a test import the app's API routes. They import "@/lib/…", which tsconfig.json maps to the
// repository's root.
import { registerHooks } from "node:module";
import { URL } from "node:url";

const ROOT = new URL("../../", import.meta.url);

registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(specifier.startsWith("@/") ? new URL(specifier.slice(2) + ".ts", ROOT).href : specifier, context)
});
