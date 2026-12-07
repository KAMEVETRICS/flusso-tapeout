// TapeOut's real step() against Flusso's simulator (lib/circuit/netlist.ts) on a fork of X Layer: every
// rule in fixtures/rules.json (constant-folded ones included), every input sequence in
// fixtures/rule-cases.json, every step's output and next state. Regenerate the fixtures with
// scripts/export-rule-fixtures.ts. Run:
//   npx cross-env FORK=1 npx hardhat test test/rules-equivalence.fork.test.js
const { expect } = require('chai');
const { ethers, network } = require('hardhat');
const { createProcessor, tapeoutRule } = require('./helpers/tapeout');
const rules = require('./fixtures/rules.json');
const cases = require('./fixtures/rule-cases.json');

const describeFork = process.env.FORK ? describe : describe.skip;

describeFork('real step() matches the simulator (forked X Layer)', function () {
  let circuits;
  const ids = {};

  before(async function () {
    await network.provider.send('evm_mine');
    const [operator] = await ethers.getSigners();
    ({ circuits } = await createProcessor(operator, 'Flusso Equivalence Test', 'FET'));
    for (const [name, rule] of Object.entries(rules)) ids[name] = await tapeoutRule(circuits, operator, rule);
  });

  for (const name of Object.keys(cases)) {
    it(`${name}: every step's output and next state`, async function () {
      for (const [index, steps] of cases[name].entries()) {
        for (const [k, step] of steps.entries()) {
          const [next, output] = await circuits.step(ids[name], step.state, step.input);
          expect([output.toLowerCase(), next.toLowerCase()], `${name} case ${index} step ${k + 1}`).to.deep.equal([step.output, step.next]);
        }
      }
    });
  }
});
