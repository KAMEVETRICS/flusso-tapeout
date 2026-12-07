// The operator wallet: Flusso's only signer on X Layer. Every write is simulated first, checked
// against the daily OKB cap, sent, and confirmed. The private key never reaches a log line.
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  http,
  type Abi,
  type AbiEvent,
  type Address,
  type Hash,
  type Hex,
  type Log,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { xLayer } from "viem/chains";
import type { SpendGuard } from "./spend-guard";
import { LOG_CHUNK_BLOCKS } from "./xlayer";

export type ChainCall = { address: Address; abi: Abi; functionName: string; args?: readonly unknown[]; value?: bigint };

export type LogFilter = { address: Address; event: AbiEvent; args?: Record<string, unknown>; fromBlock?: bigint; toBlock?: bigint };

// A call that passed every check that can fail before a transaction exists.
export type PreparedSend = { request: unknown; label: string; value: bigint };

// Hands out the operator wallet's nonce to one sender at a time (lib/chain/send-lock.ts).
export type SendLock = <T>(pendingNonce: () => Promise<number>, send: (nonce: number) => Promise<T>) => Promise<T>;

export type Operator = {
  address: Address;
  read<T>(call: ChainCall): Promise<T>;
  // Simulates the call, reserves its worst case against today's cap, and checks the OKB balance covers
  // its value and gas: everything that can fail before a transaction exists.
  prepare(call: ChainCall, label: string): Promise<PreparedSend>;
  // Sends a prepared call and waits for it; throws if it reverted or another transaction replaced it.
  broadcast(prepared: PreparedSend): Promise<{ hash: Hash; receipt: TransactionReceipt }>;
  send(call: ChainCall, label: string): Promise<{ hash: Hash; receipt: TransactionReceipt }>;
  logs(filter: LogFilter): Promise<Log[]>;
  // Who signed a transaction: how the loop tells Flusso's own checks from anyone else's.
  transactionSender(hash: Hash): Promise<Address>;
};

export function createOperator(deps: {
  privateKey: Hex;
  rpcUrl: string;
  spend: SpendGuard;
  log: (event: object) => void;
  clients?: { publicClient: PublicClient; walletClient: WalletClient };
  // Without one (tests, one-off scripts), viem picks the nonce.
  sendLock?: SendLock;
}): Operator {
  const account = privateKeyToAccount(deps.privateKey);
  const transport = http(deps.rpcUrl);
  const publicClient = deps.clients?.publicClient ?? createPublicClient({ chain: xLayer, transport });
  const walletClient = deps.clients?.walletClient ?? createWalletClient({ account, chain: xLayer, transport });

  const callArgs = (call: ChainCall) => ({ address: call.address, abi: call.abi, functionName: call.functionName, args: call.args ?? [], value: call.value });

  async function prepare(call: ChainCall, label: string): Promise<PreparedSend> {
    const value = call.value ?? 0n;
    // 1. Simulate: a call that would revert never becomes a transaction.
    const { request } = await publicClient.simulateContract({ account, ...callArgs(call) } as never);
    // 2. Reserve the worst case against today's cap, and make sure the wallet can pay it.
    const [gas, gasPrice, balance] = await Promise.all([
      publicClient.estimateContractGas({ account, ...callArgs(call) } as never),
      publicClient.getGasPrice(),
      publicClient.getBalance({ address: account.address })
    ]);
    const worstCase = value + gas * gasPrice;
    await deps.spend.reserve(worstCase);
    if (balance < worstCase) {
      throw new Error(`the operator wallet holds ${formatEther(balance)} OKB, too little for ${label} (${formatEther(worstCase)} OKB with gas); top it up`);
    }
    return { request, label, value };
  }

  async function broadcast(prepared: PreparedSend): Promise<{ hash: Hash; receipt: TransactionReceipt }> {
    // 3. Send under the lock that hands out nonces, then wait outside it.
    const write = (nonce?: number) => walletClient.writeContract({ ...(prepared.request as object), ...(nonce === undefined ? {} : { nonce }) } as never);
    const hash = deps.sendLock
      ? await deps.sendLock(() => publicClient.getTransactionCount({ address: account.address, blockTag: "pending" }), (nonce) => write(nonce))
      : await write();
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const spent = prepared.value + receipt.gasUsed * receipt.effectiveGasPrice;
    await deps.spend.record(spent);
    deps.log({ event: "chain.send", label: prepared.label, hash, mined: receipt.transactionHash, status: receipt.status, block: receipt.blockNumber, spentWei: spent });
    // viem answers with the replacement's receipt when another transaction took this one's nonce.
    if (receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) {
      throw new Error(`${prepared.label}: transaction ${hash} was replaced by ${receipt.transactionHash}`);
    }
    if (receipt.status !== "success") throw new Error(`${prepared.label} reverted on-chain (${hash})`);
    return { hash, receipt };
  }

  return {
    address: account.address,

    async read<T>(call: ChainCall): Promise<T> {
      return (await publicClient.readContract({ address: call.address, abi: call.abi, functionName: call.functionName, args: call.args ?? [] } as never)) as T;
    },

    prepare,
    broadcast,

    async send(call, label) {
      return broadcast(await prepare(call, label));
    },

    async logs(filter) {
      const latest = filter.toBlock ?? (await publicClient.getBlockNumber());
      const start = filter.fromBlock ?? (latest > LOG_CHUNK_BLOCKS ? latest - LOG_CHUNK_BLOCKS + 1n : 0n);
      const out: Log[] = [];
      for (let from = start; from <= latest; from += LOG_CHUNK_BLOCKS) {
        const to = from + LOG_CHUNK_BLOCKS - 1n < latest ? from + LOG_CHUNK_BLOCKS - 1n : latest;
        out.push(...(await publicClient.getLogs({ address: filter.address, event: filter.event, args: filter.args, fromBlock: from, toBlock: to } as never)));
      }
      return out;
    },

    async transactionSender(hash) {
      return (await publicClient.getTransaction({ hash })).from;
    }
  };
}
