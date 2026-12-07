// The browser wallet (OKX Wallet first, then any injected EIP-1193 wallet) on X Layer, chain 196.
// Flusso never sees a private key: the wallet signs the sign-in message, authority actions and payments.
import { createWalletClient, custom, getAddress, type Address, type Hex, type TypedDataDefinition, type WalletClient } from "viem";
import { xLayer } from "viem/chains";
import { api } from "./api";

type Eip1193 = { request(args: { method: string; params?: unknown }): Promise<unknown> };

function injectedWallet(): Eip1193 {
  const host = typeof window === "undefined" ? undefined : (window as unknown as { okxwallet?: Eip1193; ethereum?: Eip1193 });
  const provider = host?.okxwallet ?? host?.ethereum;
  if (!provider) throw new Error("No wallet found. Install OKX Wallet (or another browser wallet) and reload the page.");
  return provider;
}

// Connects, then makes sure the wallet is on X Layer, adding the network if the wallet lacks it.
export async function connectWallet(): Promise<{ client: WalletClient; address: Address }> {
  const transport = custom(injectedWallet());
  const [address] = await createWalletClient({ chain: xLayer, transport }).requestAddresses();
  if (!address) throw new Error("The wallet shared no account.");
  // Payments are signed and sent by the client's own account, so it needs one (lib/client/pay.ts).
  const client = createWalletClient({ account: address, chain: xLayer, transport });
  if ((await client.getChainId()) !== xLayer.id) {
    try {
      await client.switchChain({ id: xLayer.id });
    } catch (error) {
      if ((error as { code?: number }).code !== 4902) throw error;
      await client.addChain({ chain: xLayer });
      await client.switchChain({ id: xLayer.id });
    }
  }
  return { client, address: getAddress(address) };
}

// Sign-in with the wallet (EIP-4361): the server writes the message, the wallet signs it.
export async function signInWithWallet(): Promise<Address> {
  const { client, address } = await connectWallet();
  const { message } = await api<{ message: string }>("/api/auth/nonce", { body: { address } });
  const signature = await client.signMessage({ account: address, message });
  const { wallet } = await api<{ wallet: Address }>("/api/auth/verify", { body: { message, signature } });
  return wallet;
}

// Typed data from the server carries uint values as decimal strings; the wallet needs them as numbers.
export async function signTypedDataFromServer(typedData: TypedDataDefinition, expectedSigner?: Address): Promise<{ signature: Hex; signer: Address }> {
  const { client, address } = await connectWallet();
  if (expectedSigner && address.toLowerCase() !== expectedSigner.toLowerCase()) {
    throw new Error(`Switch your wallet to ${expectedSigner}: only that wallet can sign this.`);
  }
  const fields = (typedData.types as unknown as Record<string, Array<{ name: string; type: string }>>)[typedData.primaryType as string] ?? [];
  const message = { ...(typedData.message as Record<string, unknown>) };
  for (const field of fields) {
    if (/^u?int\d*$/.test(field.type) && message[field.name] !== undefined) message[field.name] = BigInt(message[field.name] as string);
  }
  const signature = await client.signTypedData({ ...typedData, message, account: address } as Parameters<WalletClient["signTypedData"]>[0]);
  return { signature, signer: address };
}

export const shortAddress = (address: string) => address.slice(0, 6) + "…" + address.slice(-4);
