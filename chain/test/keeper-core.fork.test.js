// SiteKeeper against a real TapeOut processor on a fork of X Layer, with the Strict rule netlist that
// lib/circuit/rule.ts builds (chain/test/fixtures/rules.json). Run:
//   npx cross-env FORK=1 npx hardhat test test/keeper-core.fork.test.js
const { expect } = require('chai');
const { ethers, network } = require('hardhat');
const { createProcessor, tapeoutRule } = require('./helpers/tapeout');
const rules = require('./fixtures/rules.json');

const describeFork = process.env.FORK ? describe : describe.skip;
// Input bytes (little-endian bits): bit 0 = unsupported low bit. PASS = all zero.
const PASS = '0x0000', FAIL = '0x0100';
const decision = (outHex) => ({ 1: 'PUBLISH', 2: 'REPAIR', 4: 'STRIP', 8: 'HOLD' })[Number(BigInt(outHex) & 0x0fn)];
const id = (n) => ethers.zeroPadValue(ethers.toBeHex(n), 16);

describeFork('SiteKeeper on forked X Layer (real step())', function () {
  let operator, authority, keeper;

  async function checkDecision(campaign, input) {
    const rc = await (await keeper.connect(operator).check(campaign, input)).wait();
    const ev = rc.logs.map((l) => { try { return keeper.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === 'Checked');
    return decision(ev.args.output);
  }

  before(async function () {
    await network.provider.send('evm_mine');
    [operator, authority] = await ethers.getSigners();
    const { circuits } = await createProcessor(operator, 'Flusso Keeper Test', 'FKT');
    const home = await tapeoutRule(circuits, operator, rules.strict);
    const implementation = await (await ethers.getContractFactory('SiteKeeper')).deploy();
    const factory = await (await ethers.getContractFactory('SiteKeeperFactory')).deploy(await implementation.getAddress());
    const args = [await circuits.getAddress(), home, authority.address, operator.address];
    await (await factory.deploy(...args)).wait();
    keeper = await ethers.getContractAt('SiteKeeper', await factory.predict(...args));
    await (await circuits['safeTransferFrom(address,address,uint256)'](operator.address, await keeper.getAddress(), home)).wait();
    expect(await circuits.ownerOf(home)).to.equal(await keeper.getAddress());
  });

  it('real step(): fail, fail, fail, pass gives REPAIR, REPAIR, STRIP, PUBLISH', async function () {
    const got = [];
    for (const input of [FAIL, FAIL, FAIL, PASS]) got.push(await checkDecision(id(1), input));
    expect(got).to.deep.equal(['REPAIR', 'REPAIR', 'STRIP', 'PUBLISH']);
    const [attempts, status] = await keeper.campaign(id(1));
    expect([attempts, status]).to.deep.equal([4n, 2n]); // Approved
  });

  it('fail ×4 holds, and a later check is refused', async function () {
    const got = [];
    for (let i = 0; i < 4; i++) got.push(await checkDecision(id(2), FAIL));
    expect(got).to.deep.equal(['REPAIR', 'REPAIR', 'STRIP', 'HOLD']);
    await expect(keeper.connect(operator).check(id(2), PASS)).to.be.revertedWithCustomError(keeper, 'CampaignClosed');
  });

  it('two campaigns keep separate state', async function () {
    expect(await checkDecision(id(3), FAIL)).to.equal('REPAIR');
    expect(await checkDecision(id(4), PASS)).to.equal('PUBLISH');
    expect(await checkDecision(id(3), FAIL)).to.equal('REPAIR');
    expect(await checkDecision(id(3), FAIL)).to.equal('STRIP');
  });
});
