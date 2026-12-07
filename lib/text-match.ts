const MIN_EXCERPT_CHARS = 20;
// Shorter than this, a "statement" is a fragment that can match almost anywhere.
export const MIN_STATEMENT_CHARS = 8;

// Reduces markdown and typography differences so a copied quote matches its page text.
export function normalizeForMatch(value: string) {
  return value
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, "\"")
    .replace(/[–—]/g, "-")
    .replace(/[*_`#>|\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// App screens and tables often lose the space between cells ("$750KPotential2.4x"), so the
// final comparison ignores whitespace.
function withoutWhitespace(value: string) {
  return value.replace(/\s/g, "");
}

export function excerptAppearsIn(excerpt: string, text: string) {
  const needle = normalizeForMatch(excerpt);
  return needle.length >= MIN_EXCERPT_CHARS && withoutWhitespace(normalizeForMatch(text)).includes(withoutWhitespace(needle));
}

// A statement's words, for comparing: case, punctuation and spacing don't count.
export function statementKey(text: string) {
  return normalizeForMatch(text).replace(/[^\p{L}\p{N}$%€£¥]+/gu, " ").trim();
}

// Whether a text says a statement in the same words. A replacement can add to those words, such as
// "For makers, …": inside it, they don't count.
export function says(text: string, statement: string, replacement = "") {
  const key = statementKey(statement);
  if (key.length < MIN_STATEMENT_CHARS) return false;
  const whole = (words: string) => " " + words + " ";
  const added = whole(statementKey(replacement));
  const words = whole(statementKey(text));
  return (added.includes(whole(key)) ? words.split(added).join(" | ") : words).includes(whole(key));
}
