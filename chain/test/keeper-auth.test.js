// SiteKeeper authority actions: relayed EIP-712 signatures (EOA and EIP-1271 wallets) and withdrawal.
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { time } = require('@nomicfoundation/hardhat-network-helpers');

const HOME = 1n, OTHER_RULE = 2n;
const PASS = '0x0000';
const id = (n) => ethers.zeroPadValue(ethers.toBeHex(n), 16);
const TYPES = {
  SetRule: [{ name: 'circuitId', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }],
  SetOperator: [{ name: 'operator', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }],
  WithdrawCircuit: [{ name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }],
};

describe('SiteKeeper authority signatures and withdrawal', function () {
  let authority, operator, stranger, circuits, factory, keeper;

  async function deployKeeper(authorityAddress) {
    const args = [await circuits.getAddress(), HOME, authorityAddress, operator.address];
    await factory.deploy(...args);
    const k = await ethers.getContractAt('SiteKeeper', await factory.predict(...args));
    await circuits.mint(await k.getAddress(), HOME);
    return k;
  }

  async function sign(signer, k, primaryType, message) {
    const domain = { name: 'FlussoSiteKeeper', version: '1', chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: await k.getAddress() };
    return signer.signTypedData(domain, { [primaryType]: TYPES[primaryType] }, message);
  }

  const deadline = async (seconds = 3600) => BigInt(await time.latest()) + BigInt(seconds);

  beforeEach(async function () {
    [authority, operator, stranger] = await ethers.getSigners();
    circuits = await (await ethers.getContractFactory('MockCircuits')).deploy();
    await circuits.setInfo(HOME, 9, 7, 4, 60);
    await circuits.setInfo(OTHER_RULE, 9, 7, 4, 48);
    await circuits.setResult(PASS, '0x00', '0x01');
    const implementation = await (await ethers.getContractFactory('SiteKeeper')).deploy();
    factory = await (await ethers.getContractFactory('SiteKeeperFactory')).deploy(await implementation.getAddress());
    keeper = await deployKeeper(authority.address);
  });

  it('relayed setRule from the authority works', async function () {
    const d = await deadline();
    const sig = await sign(authority, keeper, 'SetRule', { circuitId: OTHER_RULE, nonce: 0n, deadline: d });
    await expect(keeper.connect(stranger).setRuleBySig(OTHER_RULE, d, sig)).to.emit(keeper, 'RuleChanged').withArgs(OTHER_RULE);
    expect(await keeper.nonces(authority.address)).to.equal(1n);
  });

  it('relayed setOperator from the authority works', async function () {
    const d = await deadline();
    const sig = await sign(authority, keeper, 'SetOperator', { operator: stranger.address, nonce: 0n, deadline: d });
    await expect(keeper.connect(operator).setOperatorBySig(stranger.address, d, sig)).to.emit(keeper, 'OperatorChanged').withArgs(stranger.address);
  });

  it('a replayed signature fails', async function () {
    const d = await deadline();
    const sig = await sign(authority, keeper, 'SetRule', { circuitId: OTHER_RULE, nonce: 0n, deadline: d });
    await keeper.connect(stranger).setRuleBySig(OTHER_RULE, d, sig);
    await expect(keeper.connect(stranger).setRuleBySig(OTHER_RULE, d, sig)).to.be.revertedWithCustomError(keeper, 'BadSignature');
  });

  it('an expired deadline fails', async function () {
    const d = await deadline(60);
    const sig = await sign(authority, keeper, 'SetRule', { circuitId: OTHER_RULE, nonce: 0n, deadline: d });
    await time.increase(120);
    await expect(keeper.setRuleBySig(OTHER_RULE, d, sig)).to.be.revertedWithCustomError(keeper, 'ExpiredSignature');
  });

  it('a signature from the wrong signer fails', async function () {
    const d = await deadline();
    const sig = await sign(stranger, keeper, 'SetRule', { circuitId: OTHER_RULE, nonce: 0n, deadline: d });
    await expect(keeper.setRuleBySig(OTHER_RULE, d, sig)).to.be.revertedWithCustomError(keeper, 'BadSignature');
  });

  it('a signature for another keeper fails', async function () {
    const other = await deployKeeperWithHome(authority.address, 9n); // a second keeper with the same authority
    const d = await deadline();
    const sigForOther = await sign(authority, other, 'SetRule', { circuitId: OTHER_RULE, nonce: 0n, deadline: d });
    await expect(keeper.setRuleBySig(OTHER_RULE, d, sigForOther)).to.be.revertedWithCustomError(keeper, 'BadSignature');
  });

  it('a smart-wallet authority (EIP-1271) can sign', async function () {
    const wallet = await (await ethers.getContractFactory('MockSmartWallet')).deploy(authority.address);
    await circuits.setInfo(HOME, 9, 7, 4, 60);
    const walletKeeper = await deployKeeperWithHome(await wallet.getAddress(), 5n);
    const d = await deadline();
    const sig = await sign(authority, walletKeeper, 'SetRule', { circuitId: OTHER_RULE, nonce: 0n, deadline: d });
    await expect(walletKeeper.connect(stranger).setRuleBySig(OTHER_RULE, d, sig)).to.emit(walletKeeper, 'RuleChanged').withArgs(OTHER_RULE);
    // And a smart-wallet authority receives the NFT on withdrawal.
    const d2 = await deadline();
    const wsig = await sign(authority, walletKeeper, 'WithdrawCircuit', { nonce: 1n, deadline: d2 });
    await walletKeeper.connect(operator).withdrawCircuitBySig(d2, wsig);
    expect(await circuits.ownerOf(5n)).to.equal(await wallet.getAddress());
  });

  async function deployKeeperWithHome(authorityAddress, homeId) {
    await circuits.setInfo(homeId, 9, 7, 4, 60);
    const args = [await circuits.getAddress(), homeId, authorityAddress, operator.address];
    await factory.deploy(...args);
    const k = await ethers.getContractAt('SiteKeeper', await factory.predict(...args));
    await circuits.mint(await k.getAddress(), homeId);
    return k;
  }

  it("the domain's verifyingContract is the clone", async function () {
    const [, name, version, chainId, verifyingContract] = await keeper.eip712Domain();
    expect([name, version, chainId, verifyingContract]).to.deep.equal(['FlussoSiteKeeper', '1', (await ethers.provider.getNetwork()).chainId, await keeper.getAddress()]);
  });

  it('withdraw sends the NFT to the authority only, and afterwards writes revert', async function () {
    await expect(keeper.connect(authority).withdrawCircuit()).to.emit(keeper, 'CircuitWithdrawn').withArgs(authority.address);
    expect(await circuits.ownerOf(HOME)).to.equal(authority.address);
    expect(await keeper.withdrawn()).to.equal(true);
    await expect(keeper.connect(operator).check(id(1), PASS)).to.be.revertedWithCustomError(keeper, 'Withdrawn');
    await expect(keeper.connect(operator).beginReceipt(id(1), 'index.html', 'text/html', ethers.ZeroHash, '0x00')).to.be.revertedWithCustomError(keeper, 'Withdrawn');
    await expect(keeper.connect(operator).writeIndex('text/html', ethers.ZeroHash, '0x00')).to.be.revertedWithCustomError(keeper, 'Withdrawn');
    await expect(keeper.connect(operator).openSite()).to.be.revertedWithCustomError(keeper, 'Withdrawn');
    await expect(keeper.connect(operator).bindName('x.tape', 1)).to.be.revertedWithCustomError(keeper, 'Withdrawn');
  });

  it('a relayed withdrawal still sends the NFT to the authority, not the relayer', async function () {
    const d = await deadline();
    const sig = await sign(authority, keeper, 'WithdrawCircuit', { nonce: 0n, deadline: d });
    await keeper.connect(operator).withdrawCircuitBySig(d, sig);
    expect(await circuits.ownerOf(HOME)).to.equal(authority.address);
  });

  it('the operator cannot withdraw or set the rule', async function () {
    await expect(keeper.connect(operator).withdrawCircuit()).to.be.revertedWithCustomError(keeper, 'NotAuthority');
    await expect(keeper.connect(operator).setRule(OTHER_RULE)).to.be.revertedWithCustomError(keeper, 'NotAuthority');
    await expect(keeper.connect(operator).setOperator(stranger.address)).to.be.revertedWithCustomError(keeper, 'NotAuthority');
  });
});
