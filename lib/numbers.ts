// Number matching shared by the evidence agent and the campaign correctness checks.

// Numbers a text asserts, ignoring the digits inside evidence IDs it may mention inline.
export function numbersIn(text: string) {
  // Models also write fact IDs without their prefix ("fact-48").
  const withoutIds = text.replace(/\b[a-z_]+#\d+|\bfact:[\w-]+|\bfact-\d+|\bmem-\d+|\bworld:[\w-]+/gi, " ");
  return [...new Set(wholeNumbers(withoutIds))];
}

// Every whole number in a text, normalised ("1,500" and "1500.0" are both "1500"), so "500"
// is never supported by the "1500" inside a longer number.
export function wholeNumbers(text: string) {
  return (text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((raw) => String(Number(raw.replace(/,/g, ""))));
}
