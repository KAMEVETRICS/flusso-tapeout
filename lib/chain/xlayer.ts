// X Layer mainnet (chain 196) and the TapeOut contracts Flusso uses (spec §4, docs/tapeout-step-notes.md).
import process from "node:process";
import { createPublicClient, http, type Address, type PublicClient } from "viem";
import { xLayer } from "viem/chains";

export const XLAYER = {
  chainId: 196,
  rpcUrl: process.env.XLAYER_RPC_URL?.trim() || "https://rpc.xlayer.tech",
  factory: "0x1f09daefa827f02cbb40967cc91b259763760761",
  opener: "0x536add8f30f03b69f6fbf29d425a816a0dc50106",
  registry: "0xd6efb7adcc9c83dc4924ad56f6a8e4e969b9adb6",
  binding: "0x68809fd2fb343aa57d0aeb7f33defe477c9666f9",
  usdt: "0x779ded0c9e1022225f8e0630b35a9b54be713736",
  // TapeOut's fee token since late 2026: createCPU (0.1 BEM) and transistor mints (0.01 BEM each).
  bem: "0x60e62efa9405d6873c5deabd4e6cc91c25363952"
} as const satisfies { chainId: 196; rpcUrl: string } & Record<"factory" | "opener" | "registry" | "binding" | "usdt" | "bem", Address>;

// The official RPC caps eth_getLogs at 100 blocks per request.
export const LOG_CHUNK_BLOCKS = 100n;

let readClient: PublicClient | null = null;

// A read-only client for X Layer, shared by the app (sign-in checks smart-wallet signatures with it).
export function xLayerPublicClient(): PublicClient {
  readClient ??= createPublicClient({ chain: xLayer, transport: http(XLAYER.rpcUrl) }) as PublicClient;
  return readClient;
}
