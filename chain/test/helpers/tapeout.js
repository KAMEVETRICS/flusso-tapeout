// Shared fork-test helpers: create a TapeOut processor and tape out a rule, the way the live
// contracts work today (docs/tapeout-step-notes.md): createCPU and transistor mints charge BEM by
// transferFrom; tapeout charges TAPEOUT_FEE in OKB.
const { ethers, network } = require('hardhat');

const FACTORY = '0x1f09daefa827f02cbb40967cc91b259763760761';
const BEM = '0x60e62efa9405d6873c5deabd4e6cc91c25363952';
const BEM_BALANCE_SLOT = 5n;

const FACTORY_ABI = [
  'function createCPU(string name, string symbol, string story, uint256 transistorSupply, uint256 mintPrice) returns (address transistors, address circuits)',
  'event CPUCreated(address indexed circuits, address indexed transistors, address indexed creator, string name, uint256 supply, uint256 mintPrice)',
];
const CIRCUITS_ABI = [
  'function tapeout(bytes nl, uint32 nIn, uint32 nOut) payable returns (uint256)',
  'function TAPEOUT_FEE() view returns (uint256)',
  'function step(uint256 id, bytes state, bytes input) view returns (bytes, bytes)',
  'function circuitInfo(uint256 id) view returns (uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount)',
  'function ownerOf(uint256) view returns (address)',
  'function transistors() view returns (address)',
  'function safeTransferFrom(address from, address to, uint256 tokenId)',
  'event TapedOut(uint256 indexed circuitId, address indexed author, uint32 gateCount, uint32 nState)',
];

async function fundBem(address, amount) {
  const slot = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(['address', 'uint256'], [address, BEM_BALANCE_SLOT]));
  await network.provider.send('hardhat_setStorageAt', [BEM, slot, ethers.toBeHex(amount, 32)]);
}

async function createProcessor(signer, name, symbol) {
  await fundBem(signer.address, 100n * 10n ** 8n);
  const bem = new ethers.Contract(BEM, ['function approve(address,uint256) returns (bool)'], signer);
  await (await bem.approve(FACTORY, ethers.MaxUint256)).wait();
  const factory = new ethers.Contract(FACTORY, FACTORY_ABI, signer);
  const rc = await (await factory.createCPU(name, symbol, 'fork test', 1_000_000, 0)).wait();
  const ev = rc.logs.map((l) => { try { return factory.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === 'CPUCreated');
  const circuits = new ethers.Contract(ev.args.circuits, CIRCUITS_ABI, signer);
  const transistors = new ethers.Contract(ev.args.transistors, ['function mint(uint256 id, uint256 amount)'], signer);
  await (await bem.approve(ev.args.transistors, ethers.MaxUint256)).wait();
  return { circuits, transistors };
}

// Mints exactly the transistors a netlist needs, then tapes it out as a 9-in / 7-out rule.
async function tapeoutRule(circuits, signer, fixture, { mintFor = true } = {}) {
  if (mintFor) {
    const transistors = new ethers.Contract(await circuits.transistors(), ['function mint(uint256 id, uint256 amount)'], signer);
    await (await transistors.mint(0, fixture.nNand)).wait();
    await (await transistors.mint(1, fixture.nLatch)).wait();
  }
  const rc = await (await circuits.connect(signer).tapeout(fixture.netlistHex, 9, 7, { value: await circuits.TAPEOUT_FEE() })).wait();
  const ev = rc.logs.map((l) => { try { return circuits.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === 'TapedOut');
  return ev.args.circuitId;
}

module.exports = { FACTORY, BEM, fundBem, createProcessor, tapeoutRule };
