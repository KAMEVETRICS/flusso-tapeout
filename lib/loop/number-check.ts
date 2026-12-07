// The number check (spec §6.4): every number a claim states must appear in the quote that backs it.
// "1,500" matches "1500"; "grew 40%" backed by a quote saying 14% does not.
import { numbersIn, wholeNumbers } from "../numbers";

// The numbers in the claim that its quote does not contain, in the order the claim states them.
export function unmatchedNumbers(claimText: string, quote: string): string[] {
  const quoted = new Set(wholeNumbers(quote));
  return numbersIn(claimText).filter((value) => !quoted.has(value));
}

export function claimNumbersMatch(claimText: string, quote: string): boolean {
  return unmatchedNumbers(claimText, quote).length === 0;
}
