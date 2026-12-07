# TapeOut on X Layer: what the day-1 spike found

Checked on 26 Nov 2026 against a fork of X Layer mainnet (chain 196), by
`chain/test/spike-latch.fork.test.js` and `chain/test/spike-latch2.fork.test.js` (7 tests, all passing).
Tasks 3, 5, 6 and 10 follow these notes.

Latch circuits work. No FALLBACK is needed.

## The five questions

1. **`step` takes `(circuitId, state, input)` and returns `(newState, output)`.**
   State comes **before** input. Assuming the opposite order failed in 7 out of 7 observations; this
   order fits all 7. Test A pins it: a circuit with a constant output `0x04` returns `[newState, 0x04]`.
   ABI: `function step(uint256 circuitId, bytes state, bytes input) view returns (bytes newState, bytes output)`.
2. **State bits follow element order:** the k-th LATCH element in the netlist is state bit k, packed
   little-endian like inputs (bit k is byte k>>3, bit k&7). Test A: L0 set gives `0x01`, L1 set gives `0x02`.
3. **A LATCH's `d` may reference a later signal.** Tape-out accepts it, and the toggle and test D behave
   correctly. During a step, a latch's output is its **old** stored bit (test B). The new state is the
   value of each `d` after the whole netlist is evaluated.
4. **`step` can be called through STATICCALL** (a `view` interface) from a contract, inside a real
   transaction (`StepProbe`).
5. **Gas:** `step` on a 4-latch, 16-NAND circuit used **77,107 gas** through STATICCALL.

## Other findings

- **`eval()` refuses circuits with latches:** it reverts with `has latch: use step`. Stateful rules
  must be run with `step`.
- `circuitInfo(id)` reports `nState` equal to the number of LATCH elements (for example `[1, 3, 2, 6]`:
  1 input, 3 outputs, 2 latches, 6 elements).
- **Fees changed since October, and some are now paid in BEM.** BEM is the ERC-20
  `0x60e62efa9405d6873c5deabd4e6cc91c25363952`, with symbol BEM, 8 decimals and about 15,880 in total
  supply. Its owner is the factory owner, `0xB3D85b42A045c1A88D800CAD0F55d2566a4D3138`.
  - The factory's `createCPU` is now **non-payable**: it reverts if any OKB is sent. It pulls
    `deployFee() = 10,000,000` (0.1 BEM) with `transferFrom`, so the caller must first `approve` the factory.
  - A transistor `mint(id, amount)` is now **non-payable** too. It pulls `protocolFee() = 1,000,000`
    (0.01 BEM) per mint transaction, so the caller must `approve` the processor's transistors contract.
    With mint price 0, two mints cost exactly 0.02 BEM plus gas.
  - `TAPEOUT_FEE()` is still **0.0013 OKB**, paid in OKB with the call, on the newest processor (#454).
  - The opener's `FEE()` is still **0.08 OKB**, paid in OKB.
- On a fork, an account is given BEM by writing balance slot 5: `keccak256(abi.encode(account, 5))`.
- The Hardhat fork caps a transaction's gas at 16,777,216.
- `rpc.xlayer.tech` limits `eth_getLogs` to 100 blocks per request.

## What this changes

- **Task 3:** the simulator's `stepNetlist(netlist, nIn, nOut, inputBits, stateBits)` keeps its own
  argument order; only the on-chain ABI puts state first.
- **Task 5:** create the latches in state-bit order A, B, C, L, so bit 0 is A and bit 3 is L, matching
  `docs/check-inputs-v1.md`.
- **Task 6:** `ITapeOutCircuits.step(uint256 id, bytes state, bytes input) returns (bytes newState, bytes output)`.
- **Tasks 9 and 10:** the operator needs **BEM** as well as OKB. That means 0.1 BEM to create the Flusso
  processor once, and 0.02 BEM per publisher onboarding (one NAND mint and one LATCH mint), with
  `approve` given to the factory and to the transistors contract. The spend guard tracks OKB only, and
  the BEM balance is checked before onboarding.
- **Task 29:** the operator wallet needs about 1 BEM as well as about 1 OKB.
