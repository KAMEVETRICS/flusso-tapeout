// Writing a campaign's receipt to its publisher's DeWEB site through the keeper, resumably:
// each file's progress is read back from the registry, so an interrupted upload continues at the
// next chunk, and the receipt is sealed (finishReceipt) only once every file is complete.
import { getAbiItem, isAddressEqual, parseEventLogs, sha256, toHex, type Address, type Hash, type Hex } from "viem";
import { KeeperInterferenceError } from "../loop/run-loop";
import { REGISTRY_ABI, SITE_KEEPER_ABI } from "./abis";
import { campaignIdToBytes16 } from "./ids";
import type { Operator } from "./operator";
import { XLAYER } from "./xlayer";

// The registry accepts up to 24,000 bytes per chunk, but a 24,000-byte chunk written through the
// keeper needs ~16.8M gas, above the 16,777,216 per-transaction cap (measured on the fork).
// 16,000 bytes needs ~11M.
export const CHUNK_BYTES = 16_000;
export type ReceiptFile = { name: string; contentType: string; bytes: Uint8Array };

const PUBLISHED = 4;
const RECEIPT_EVENT = getAbiItem({ abi: SITE_KEEPER_ABI, name: "Receipt" });
const INDEX_PATH = "index.html";

function chunksOf(bytes: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_BYTES) out.push(bytes.subarray(i, i + CHUNK_BYTES));
  return out.length ? out : [new Uint8Array(0)];
}

async function storedProgress(op: Operator, container: Address, path: string) {
  const [, , storedSha, , chunkCount] = await op.read<readonly [number, string, Hex, number, bigint]>({ address: XLAYER.registry, abi: REGISTRY_ABI, functionName: "fileInfo", args: [container, path] });
  return { storedSha, chunkCount: Number(chunkCount) };
}

// Uploads one file, resuming if the registry already holds a prefix of exactly this content.
async function uploadFile(
  op: Operator,
  container: Address,
  path: string,
  bytes: Uint8Array,
  begin: (sha: Hex, first: Hex) => Promise<unknown>,
  append: (index: bigint, chunk: Hex) => Promise<unknown>
) {
  const sha = sha256(bytes);
  const chunks = chunksOf(bytes);
  const { storedSha, chunkCount } = await storedProgress(op, container, path);
  let have = storedSha.toLowerCase() === sha.toLowerCase() ? chunkCount : 0;
  if (have === 0) {
    await begin(sha, toHex(chunks[0]));
    have = 1;
  }
  for (let i = have; i < chunks.length; i++) await append(BigInt(i), toHex(chunks[i]));
  const done = await storedProgress(op, container, path);
  if (done.storedSha.toLowerCase() !== sha.toLowerCase() || done.chunkCount !== chunks.length) {
    throw new Error(`${path} is incomplete on-chain: ${done.chunkCount} of ${chunks.length} chunks`);
  }
  return sha;
}

// The seal (finishReceipt's Receipt event) of a campaign already published: it must be Flusso's own.
// The publisher may seal a receipt itself (spec 6.7); Flusso does not link such a page as its receipt.
async function earlierSeal(op: Operator, keeper: Address, id: Hex, campaignId: string, fromBlock: bigint): Promise<Hash> {
  const logs = await op.logs({ address: keeper, event: RECEIPT_EVENT, args: { campaignId: id }, fromBlock });
  const seal = parseEventLogs({ abi: SITE_KEEPER_ABI, logs, eventName: "Receipt" }).find(
    (event) => (event.args as { campaignId: Hex }).campaignId.toLowerCase() === id.toLowerCase()
  );
  if (!seal) throw new Error(`campaign ${campaignId} is published, but its Receipt event was not found after block ${fromBlock}`);
  const sender = await op.transactionSender(seal.transactionHash as Hash);
  if (!isAddressEqual(sender, op.address)) {
    throw new KeeperInterferenceError(`campaign ${campaignId}'s receipt was sealed by ${sender}, not by Flusso's operator`);
  }
  return seal.transactionHash as Hash;
}

// opts.sealSearchFrom: the block the campaign's checks started from, where an earlier seal is looked for.
export async function publishReceipt(
  op: Operator,
  keeper: Address,
  campaignId: string,
  files: ReceiptFile[],
  opts: { sealSearchFrom: bigint }
): Promise<{ paths: string[]; sealTx: Hash }> {
  if (!files.length) throw new Error("a receipt needs at least one file");
  const id = campaignIdToBytes16(campaignId);
  const container = await op.read<Address>({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "container" });
  const paths: string[] = [];
  const shas: Hex[] = [];
  const [, status] = await op.read<readonly [number, number, bigint, Hex]>({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "campaign", args: [id] });
  const alreadyPublished = Number(status) === PUBLISHED;

  for (const file of files) {
    const path = await op.read<string>({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "receiptPath", args: [id, file.name] });
    paths.push(path);
    if (alreadyPublished) continue;
    shas.push(
      await uploadFile(
        op,
        container,
        path,
        file.bytes,
        (sha, first) => op.send({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "beginReceipt", args: [id, file.name, file.contentType, sha, first] }, `receipt ${file.name} chunk 0`),
        (index, chunk) => op.send({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "appendReceipt", args: [id, file.name, index, chunk] }, `receipt ${file.name} chunk ${index}`)
      )
    );
  }
  if (alreadyPublished) return { paths, sealTx: await earlierSeal(op, keeper, id, campaignId, opts.sealSearchFrom) };
  const { hash } = await op.send({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "finishReceipt", args: [id, files.map((f) => f.name), shas] }, `seal receipt ${campaignId}`);
  return { paths, sealTx: hash };
}

export async function publishIndex(op: Operator, keeper: Address, html: string): Promise<void> {
  const container = await op.read<Address>({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "container" });
  await uploadFile(
    op,
    container,
    INDEX_PATH,
    new TextEncoder().encode(html),
    (sha, first) => op.send({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "writeIndex", args: ["text/html; charset=utf-8", sha, first] }, "index chunk 0"),
    (index, chunk) => op.send({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "appendIndex", args: [index, chunk] }, `index chunk ${index}`)
  );
}
