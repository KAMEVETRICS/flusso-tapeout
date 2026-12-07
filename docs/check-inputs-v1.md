# Check input version 1

This is how a campaign's measurements become a rule circuit's input bits, and how the circuit's output
bits are read back. It is fixed once shipped. A change means version 2, and every receipt records the
version it used. The code is `lib/circuit/encoding.ts`.

Bits are packed little-endian, as TapeOut's `step()` expects: bit k goes in byte k>>3, at position k&7.

- **inputs:** bits 0–1 unsupported (bit 0 is the least significant), 2–3 conflicts, 4–5 time-sensitive, 6 missing primary, 7 stale, 8 agent missing;
- **outputs:** bit 0 PUBLISH, 1 REPAIR, 2 STRIP, 3 HOLD, 4 failClaims, 5 failSources, 6 failAgent;
- **state:** bit 0 A, 1 B, 2 C, 3 L.

Each count saturates at 3, so 3 means "3 or more". Exactly one of the four decision bits is set on every
step. The latches are created in state-bit order (A, B, C, L) because, on X Layer, the k-th LATCH element
in a netlist is state bit k (docs/tapeout-step-notes.md).
