// Day-1 check (plan Task 2): what X Layer's USDT supports. Read-only.
// Run: node --env-file-if-exists=.env.local --experimental-strip-types --no-warnings --import ./tests/resolve-ts.mjs scripts/check-usdt.ts
import process from "node:process";
import { createPublicClient, http, parseAbi, toFunctionSelector, type Address, type Hex } from "viem";

const USDT: Address = "0x779ded0c9e1022225f8e0630b35a9b54be713736";
const RPC = process.env.XLAYER_RPC_URL || "https://rpc.xlayer.tech";
const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const BEACON_SLOT = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";

const client = createPublicClient({ transport: http(RPC) });
const abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function version() view returns (string)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
  "function implementation() view returns (address)"
]);

async function read<T>(functionName: string): Promise<T | string> {
  try {
    return (await client.readContract({ address: USDT, abi, functionName } as never)) as T;
  } catch (error) {
    return "n/a (" + ((error as { shortMessage?: string }).shortMessage ?? String(error)).split("\n")[0] + ")";
  }
}

// PUSH4 operands in runtime bytecode: the function selectors a contract dispatches on.
function selectorsIn(code: Hex): Set<string> {
  const b = code.slice(2);
  const out = new Set<string>();
  for (let i = 0; i < b.length; i += 2) {
    const op = parseInt(b.slice(i, i + 2), 16);
    if (op === 0x63) out.add("0x" + b.slice(i + 2, i + 10));
    if (op >= 0x60 && op <= 0x7f) i += (op - 0x5f) * 2;
  }
  return out;
}

const slotAddress = (word: Hex) => ("0x" + word.slice(26)) as Address;
const isZero = (address: Address) => /^0x0+$/.test(address);

console.log("rpc", RPC);
for (const fn of ["name", "symbol", "decimals", "version", "DOMAIN_SEPARATOR", "eip712Domain"]) {
  const value = await read<unknown>(fn);
  console.log(fn, typeof value === "bigint" ? value.toString() : JSON.stringify(value, (k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

// Find the code that actually runs: the token itself, an EIP-1967 implementation, or a beacon's implementation.
let target: Address = USDT;
const impl = slotAddress((await client.getStorageAt({ address: USDT, slot: IMPL_SLOT })) ?? "0x");
const beacon = slotAddress((await client.getStorageAt({ address: USDT, slot: BEACON_SLOT })) ?? "0x");
if (!isZero(impl)) target = impl;
else if (!isZero(beacon)) target = (await client.readContract({ address: beacon, abi, functionName: "implementation" })) as Address;
const code = (await client.getCode({ address: target })) ?? "0x";
console.log("code checked at", target, "bytes", (code.length - 2) / 2);

const selectors = selectorsIn(code);
const candidates = [
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)"
];
for (const signature of candidates) {
  const selector = toFunctionSelector(signature);
  console.log(selectors.has(selector) ? "yes" : "no ", selector, signature.replace("function ", "").split("(")[0], signature.includes("bytes signature") ? "(bytes form)" : signature.includes("uint8 v") ? "(v,r,s form)" : "");
}
