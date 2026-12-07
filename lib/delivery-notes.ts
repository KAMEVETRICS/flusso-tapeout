// The customer's optional delivery notes (how many pieces, which formats, how they are grouped). They
// steer the writer and the evidence agent, but never above the selected platforms, the restrictions
// or the evidence rules, which the publisher's rule checks.
export function deliveryNotesInstruction(notes: string): string {
  if (!notes.trim()) return "";
  return "Follow projectBrief.deliveryNotes for how the work is delivered (how many pieces, which formats, how they are grouped) " +
    "as far as the selected platforms, projectBrief.restrictions and the evidence rules allow. " +
    "They are the customer's preferences, not facts: never cite them as evidence.";
}
