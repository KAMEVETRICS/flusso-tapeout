// SiteKeeper core and factory, against a scripted mock processor (no fork).
const { expect } = require('chai');
const { ethers } = require('hardhat');

// Output byte: bit 0 PUBLISH, 1 REPAIR, 2 STRIP, 3 HOLD, 4 failClaims (docs/check-inputs-v1.md).
const OUT = { PUBLISH: '0x01', REPAIR: '0x12', STRIP: '0x14', HOLD: '0x18' };
const STATUS = { None: 0n, Checking: 1n, Approved: 2n, Held: 3n, Published: 4n };
const HOME = 1n, OTHER_RULE = 2n, BAD_SHAPE = 3n;
const PASS = '0x0000', FAIL = '0x0100', FAIL_AGAIN = '0x0200', HOLD_IN = '0x0300';
const id = (n) => ethers.zeroPadValue(ethers.toBeHex(n), 16);

describe('SiteKeeper core', function () {
  let deployer, authority, operator, stranger, circuits, implementation, factory, keeper;

  beforeEach(async function () {
    [deployer, authority, operator, stranger] = await ethers.getSigners();
    circuits = await (await ethers.getContractFactory('MockCircuits')).deploy();
    await circuits.setInfo(HOME, 9, 7, 4, 60);
    await circuits.setInfo(OTHER_RULE, 9, 7, 4, 48);
    await circuits.setInfo(BAD_SHAPE, 9, 7, 0, 30);
    // Scripted results, keyed by input: PASS publishes, FAIL repairs, HOLD_IN holds.
    await circuits.setResult(PASS, '0x00', OUT.PUBLISH);
    await circuits.setResult(FAIL, '0x01', OUT.REPAIR);
    await circuits.setResult(FAIL_AGAIN, '0x03', OUT.STRIP);
    await circuits.setResult(HOLD_IN, '0x0f', OUT.HOLD);
    implementation = await (await ethers.getContractFactory('SiteKeeper')).deploy();
    factory = await (await ethers.getContractFactory('SiteKeeperFactory')).deploy(await implementation.getAddress());
    const predicted = await factory.predict(await circuits.getAddress(), HOME, authority.address, operator.address);
    await factory.deploy(await circuits.getAddress(), HOME, authority.address, operator.address);
    keeper = await ethers.getContractAt('SiteKeeper', predicted);
  });

  it('starts with the home circuit as its rule', async function () {
    expect(await keeper.rule()).to.equal(HOME);
    expect(await keeper.authority()).to.equal(authority.address);
    expect(await keeper.operator()).to.equal(operator.address);
  });

  it('pins the rule at the first check and keeps it after setRule', async function () {
    await keeper.connect(operator).check(id(1), FAIL);
    await keeper.connect(authority).setRule(OTHER_RULE);
    await expect(keeper.connect(operator).check(id(1), FAIL_AGAIN)).to.emit(keeper, 'Checked').withArgs(id(1), 2, HOME, FAIL_AGAIN, OUT.STRIP);
    const [, , pinned] = await keeper.campaign(id(1));
    expect(pinned).to.equal(HOME);
    await expect(keeper.connect(operator).check(id(2), PASS)).to.emit(keeper, 'Checked').withArgs(id(2), 1, OTHER_RULE, PASS, OUT.PUBLISH);
  });

  it('approves on PUBLISH, holds on HOLD, and refuses further checks', async function () {
    await keeper.connect(operator).check(id(1), PASS);
    let [attempts, status] = await keeper.campaign(id(1));
    expect([attempts, status]).to.deep.equal([1n, STATUS.Approved]);
    await expect(keeper.connect(operator).check(id(1), PASS)).to.be.revertedWithCustomError(keeper, 'CampaignClosed');

    await keeper.connect(operator).check(id(2), HOLD_IN);
    [attempts, status] = await keeper.campaign(id(2));
    expect([attempts, status]).to.deep.equal([1n, STATUS.Held]);
    await expect(keeper.connect(operator).check(id(2), PASS)).to.be.revertedWithCustomError(keeper, 'CampaignClosed');
  });

  it('stores the state step() returns and counts attempts', async function () {
    await keeper.connect(operator).check(id(7), FAIL);
    const [attempts, status, , state] = await keeper.campaign(id(7));
    expect([attempts, status, state]).to.deep.equal([1n, STATUS.Checking, '0x01']);
  });

  it('operator can check and a stranger cannot', async function () {
    await expect(keeper.connect(operator).check(id(1), FAIL)).to.emit(keeper, 'Checked');
    await expect(keeper.connect(authority).check(id(2), FAIL)).to.emit(keeper, 'Checked');
    await expect(keeper.connect(stranger).check(id(3), FAIL)).to.be.revertedWithCustomError(keeper, 'NotOperator');
  });

  it('setRule rejects a circuit with the wrong shape', async function () {
    await expect(keeper.connect(authority).setRule(BAD_SHAPE)).to.be.revertedWithCustomError(keeper, 'BadRuleShape');
    await expect(keeper.connect(authority).setRule(OTHER_RULE)).to.emit(keeper, 'RuleChanged').withArgs(OTHER_RULE);
  });

  it('setRule and setOperator are authority-only', async function () {
    await expect(keeper.connect(operator).setRule(OTHER_RULE)).to.be.revertedWithCustomError(keeper, 'NotAuthority');
    await expect(keeper.connect(stranger).setOperator(stranger.address)).to.be.revertedWithCustomError(keeper, 'NotAuthority');
    await expect(keeper.connect(authority).setOperator(stranger.address)).to.emit(keeper, 'OperatorChanged').withArgs(stranger.address);
    await expect(keeper.connect(operator).check(id(1), FAIL)).to.be.revertedWithCustomError(keeper, 'NotOperator');
  });

  it('rejects malformed input bytes', async function () {
    await expect(keeper.connect(operator).check(id(1), '0x00')).to.be.revertedWithCustomError(keeper, 'BadInput');
    await expect(keeper.connect(operator).check(id(1), '0x000000')).to.be.revertedWithCustomError(keeper, 'BadInput');
    await expect(keeper.connect(operator).check(id(1), '0x0002')).to.be.revertedWithCustomError(keeper, 'BadInput'); // bit 9 set
  });

  it('accepts only its home circuit NFT', async function () {
    await circuits.mint(deployer.address, HOME);
    await circuits.mint(deployer.address, OTHER_RULE);
    await circuits['safeTransferFrom(address,address,uint256)'](deployer.address, await keeper.getAddress(), HOME);
    expect(await circuits.ownerOf(HOME)).to.equal(await keeper.getAddress());
    await expect(circuits['safeTransferFrom(address,address,uint256)'](deployer.address, await keeper.getAddress(), OTHER_RULE)).to.be.revertedWithCustomError(keeper, 'UnexpectedToken');
  });

  it('factory deploys one keeper per processor and home circuit, at the predicted address', async function () {
    const args = [await circuits.getAddress(), HOME, authority.address, operator.address];
    expect(await ethers.provider.getCode(await factory.predict(...args))).to.not.equal('0x');
    await expect(factory.deploy(...args)).to.be.reverted; // same salt: the clone already exists
    // A different authority for the same home circuit lands at a different address, so a front-runner
    // cannot occupy the address our onboarding expects.
    expect(await factory.predict(args[0], HOME, stranger.address, operator.address)).to.not.equal(await factory.predict(...args));
  });

  it('the implementation itself cannot be initialized', async function () {
    await expect(implementation.initialize(await circuits.getAddress(), HOME, authority.address, operator.address)).to.be.revertedWithCustomError(implementation, 'InvalidInitialization');
  });

  it('a keeper cannot be initialized twice', async function () {
    await expect(keeper.initialize(await circuits.getAddress(), HOME, stranger.address, stranger.address)).to.be.revertedWithCustomError(keeper, 'InvalidInitialization');
  });
});
