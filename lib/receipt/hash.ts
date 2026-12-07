// What a receipt's deliverable hash covers (spec §6.9): the final copy, normalised so copying it
// between editors does not change it. The text-only hash also drops links, which platforms rewrite.
// The page's verifier script repeats exactly these steps in the browser.
import { createHash } from "node:crypto";
import type { Hex } from "viem";

// Unicode NFC, LF line endings, trailing whitespace trimmed on every line and at the end.
export function normalizeDeliverable(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\s+$/, "");
}

export function stripLinks(text: string): string {
  return text.replace(/https?:\/\/\S+/g, "");
}

const sha256 = (text: string) => ("0x" + createHash("sha256").update(text, "utf8").digest("hex")) as Hex;

export function deliverableHashes(text: string): { full: Hex; textOnly: Hex } {
  return { full: sha256(normalizeDeliverable(text)), textOnly: sha256(normalizeDeliverable(stripLinks(text))) };
}
