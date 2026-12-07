// SiteKeeper receipts and site, against the real TapeOut opener, SiteRegistry and DomainBinding on a
// fork of X Layer. Run: npx cross-env FORK=1 npx hardhat test test/keeper-site.fork.test.js
const { expect } = require('chai');
const { ethers, network } = require('hardhat');
const { FACTORY, createProcessor, tapeoutRule } = require('./helpers/tapeout');
const rules = require('./fixtures/rules.json');

const OPENER = '0x536add8f30f03b69f6fbf29d425a816a0dc50106';
const REGISTRY = '0xd6efb7adcc9c83dc4924ad56f6a8e4e969b9adb6';
const BINDING = '0x68809fd2fb343aa57d0aeb7f33defe477c9666f9';
const REGISTRY_ABI = ['function fileInfo(address container, string path) view returns (uint32 size, string contentType, bytes32 sha256Hash, uint40 updatedAt, uint256 chunkCount)'];
const OPENER_ABI = ['function FEE() view returns (uint256)', 'function isOpened(address circuits, uint256 tokenId) view returns (bool)'];
const BINDING_ABI = ['function monthlyFee() view returns (uint256)', 'function isLive(string name, address container) view returns (bool)'];
const PASS = '0x0000', FAIL = '0x0100';
const CHUNK = 24_000;
const id = (n) => ethers.zeroPadValue(ethers.toBeHex(n), 16);
const sha = (bytes) => ethers.sha256(bytes);

const describeFork = process.env.FORK ? describe : describe.skip;

describeFork('SiteKeeper receipts and site on forked X Layer', function () {
  let operator, authority, stranger, circuits, keeper, home, registry, container;

  async function upload(campaignId, fileName, bytes) {
    await (await keeper.connect(operator).beginReceipt(campaignId, fileName, 'text/html; charset=utf-8', sha(bytes), bytes.slice(0, CHUNK))).wait();
    for (let i = 1; i * CHUNK < bytes.length; i++) {
      await (await keeper.connect(operator).appendReceipt(campaignId, fileName, i, bytes.slice(i * CHUNK, (i + 1) * CHUNK))).wait();
    }
  }

  before(async function () {
    await network.provider.send('evm_mine');
    [operator, authority, stranger] = await ethers.getSigners();
    ({ circuits } = await createProcessor(operator, 'Flusso Site Test', 'FST'));
    home = await tapeoutRule(circuits, operator, rules.strict);
    const implementation = await (await ethers.getContractFactory('SiteKeeper')).deploy();
    const factory = await (await ethers.getContractFactory('SiteKeeperFactory')).deploy(await implementation.getAddress());
    const args = [await circuits.getAddress(), home, authority.address, operator.address];
    await (await factory.deploy(...args)).wait();
    keeper = await ethers.getContractAt('SiteKeeper', await factory.predict(...args));
    await (await circuits['safeTransferFrom(address,address,uint256)'](operator.address, await keeper.getAddress(), home)).wait();
    registry = new ethers.Contract(REGISTRY, REGISTRY_ABI, operator);
    container = await keeper.container();

    const opener = new ethers.Contract(OPENER, OPENER_ABI, operator);
    await (await keeper.connect(operator).openSite({ value: await opener.FEE() })).wait();
    expect(await opener.isOpened(await circuits.getAddress(), home)).to.equal(true);
  });

  it('receiptPath is c/<32 lowercase hex>/<fileName>', async function () {
    expect(await keeper.receiptPath(id(0xabc), 'index.html')).to.equal('c/00000000000000000000000000000abc/index.html');
    await expect(keeper.receiptPath(id(1), '../x')).to.be.revertedWithCustomError(keeper, 'BadFileName');
    await expect(keeper.receiptPath(id(1), 'Index.HTML')).to.be.revertedWithCustomError(keeper, 'BadFileName');
    await expect(keeper.receiptPath(id(1), '')).to.be.revertedWithCustomError(keeper, 'BadFileName');
  });

  it('writes a receipt only after PUBLISH, under c/<id>/', async function () {
    const campaign = id(1);
    const page = ethers.toUtf8Bytes('<!doctype html><title>r</title>' + 'x'.repeat(30_000)); // two chunks
    await (await keeper.connect(operator).check(campaign, FAIL)).wait();
    await expect(keeper.connect(operator).beginReceipt(campaign, 'index.html', 'text/html', sha(page), page.slice(0, CHUNK))).to.be.revertedWithCustomError(keeper, 'NotApproved');
    await (await keeper.connect(operator).check(campaign, PASS)).wait(); // PUBLISH -> Approved
    await upload(campaign, 'index.html', page);
    await expect(keeper.connect(operator).finishReceipt(campaign, ['index.html'], [sha(page)])).to.emit(keeper, 'Receipt');
    const [size, , hash, , chunkCount] = await registry.fileInfo(container, await keeper.receiptPath(campaign, 'index.html'));
    expect([Number(size), hash, Number(chunkCount)]).to.deep.equal([page.length, sha(page), 2]);
    const [, status] = await keeper.campaign(campaign);
    expect(status).to.equal(4n); // Published
  });

  it('finishReceipt refuses a manifest whose hash does not match the uploaded file', async function () {
    const campaign = id(2);
    const page = ethers.toUtf8Bytes('<p>two</p>');
    await (await keeper.connect(operator).check(campaign, PASS)).wait();
    await upload(campaign, 'index.html', page);
    await expect(keeper.connect(operator).finishReceipt(campaign, ['index.html'], [sha(ethers.toUtf8Bytes('other'))])).to.be.revertedWithCustomError(keeper, 'ReceiptMismatch');
  });

  it('a published campaign cannot be rewritten', async function () {
    const page = ethers.toUtf8Bytes('<p>again</p>');
    await expect(keeper.connect(operator).beginReceipt(id(1), 'index.html', 'text/html', sha(page), page)).to.be.revertedWithCustomError(keeper, 'NotApproved');
    await expect(keeper.connect(operator).finishReceipt(id(1), ['index.html'], [sha(page)])).to.be.revertedWithCustomError(keeper, 'NotApproved');
  });

  it('index.html can be rewritten', async function () {
    for (const text of ['<p>v1</p>', '<p>v2</p>']) {
      const bytes = ethers.toUtf8Bytes(text);
      await (await keeper.connect(operator).writeIndex('text/html; charset=utf-8', sha(bytes), bytes)).wait();
      const [, , hash] = await registry.fileInfo(container, 'index.html');
      expect(hash).to.equal(sha(bytes));
    }
  });

  it('openSite opens the container and bindName makes <home>.2.<n>.tape live', async function () {
    const factory = new ethers.Contract(FACTORY, ['function cpuCount() view returns (uint256)'], operator);
    const processorNumber = (await factory.cpuCount()) - 1n;
    const name = `${home}.2.${processorNumber}.tape`;
    const binding = new ethers.Contract(BINDING, BINDING_ABI, operator);
    await (await keeper.connect(operator).bindName(name, 12, { value: 12n * (await binding.monthlyFee()) })).wait();
    expect(await binding.isLive(name, container)).to.equal(true);
  });

  it('a stranger cannot write', async function () {
    const bytes = ethers.toUtf8Bytes('<p>no</p>');
    await (await keeper.connect(operator).check(id(3), PASS)).wait();
    await expect(keeper.connect(stranger).beginReceipt(id(3), 'index.html', 'text/html', sha(bytes), bytes)).to.be.revertedWithCustomError(keeper, 'NotOperator');
    await expect(keeper.connect(stranger).writeIndex('text/html', sha(bytes), bytes)).to.be.revertedWithCustomError(keeper, 'NotOperator');
    await expect(keeper.connect(stranger).openSite()).to.be.revertedWithCustomError(keeper, 'NotOperator');
    await expect(keeper.connect(stranger).bindName('x.tape', 1)).to.be.revertedWithCustomError(keeper, 'NotOperator');
  });
});
