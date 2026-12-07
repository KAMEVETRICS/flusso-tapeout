// ABIs for everything Flusso calls on X Layer. Flusso's own contracts come from Hardhat's artifacts
// (npm run chain:abis); TapeOut's are hand-written from the live contracts (docs/tapeout-step-notes.md).
import { parseAbi } from "viem";

export { SITE_KEEPER_ABI, SITE_KEEPER_BYTECODE } from "./generated/site-keeper";
export { SITE_KEEPER_FACTORY_ABI, SITE_KEEPER_FACTORY_BYTECODE } from "./generated/site-keeper-factory";

export const TAPEOUT_FACTORY_ABI = parseAbi([
  // Non-payable since late 2026: deployFee is pulled in BEM with transferFrom.
  "function createCPU(string name, string symbol, string story, uint256 transistorSupply, uint256 mintPrice) returns (address transistors, address circuits)",
  "function deployFee() view returns (uint256)",
  "function protocolFee() view returns (uint256)",
  "function cpuCount() view returns (uint256)",
  "function cpuAt(uint256 index) view returns (address)",
  "event CPUCreated(address indexed circuits, address indexed transistors, address indexed creator, string name, uint256 supply, uint256 mintPrice)"
]);

export const CIRCUITS_ABI = parseAbi([
  "function tapeout(bytes nl, uint32 nIn, uint32 nOut) payable returns (uint256)",
  "function TAPEOUT_FEE() view returns (uint256)",
  // State comes BEFORE input; returns (newState, output).
  "function step(uint256 circuitId, bytes state, bytes input) view returns (bytes newState, bytes output)",
  "function circuitInfo(uint256 circuitId) view returns (uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount)",
  "function netlist(uint256 circuitId) view returns (bytes)",
  "function ownerOf(uint256 circuitId) view returns (address)",
  "function transistors() view returns (address)",
  "function safeTransferFrom(address from, address to, uint256 tokenId)",
  "event TapedOut(uint256 indexed circuitId, address indexed author, uint32 gateCount, uint32 nState)"
]);

export const TRANSISTORS_ABI = parseAbi([
  // Non-payable since late 2026: the protocol fee is pulled in BEM with transferFrom.
  "function mint(uint256 id, uint256 amount)",
  "function mintPrice() view returns (uint256)",
  "function protocolFee() view returns (uint256)",
  "function balanceOf(address account, uint256 id) view returns (uint256)"
]);

export const OPENER_ABI = parseAbi([
  "function FEE() view returns (uint256)",
  "function open(address circuits, uint256 tokenId) payable",
  "function accountOf(address circuits, uint256 tokenId) view returns (address)",
  "function isOpened(address circuits, uint256 tokenId) view returns (bool)"
]);

export const REGISTRY_ABI = parseAbi([
  "function fileInfo(address container, string path) view returns (uint32 size, string contentType, bytes32 sha256Hash, uint40 updatedAt, uint256 chunkCount)",
  "function putFile(address container, string path, string contentType, bytes32 sha256Hash, bytes data)",
  "function appendChunk(address container, string path, uint256 expectIndex, bytes data)"
]);

export const BINDING_ABI = parseAbi([
  "function monthlyFee() view returns (uint256)",
  "function bind(string name, address container, uint256 months) payable",
  "function isLive(string name, address container) view returns (bool)"
]);

export const ERC20_ABI = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function decimals() view returns (uint8)",
  "event Transfer(address indexed from, address indexed to, uint256 value)"
]);
