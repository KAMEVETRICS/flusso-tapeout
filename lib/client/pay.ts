// Paying for one campaign from the browser wallet (spec §6.10). With x402, the payer signs one EIP-3009
// TransferWithAuthorization for exactly the fee; OKX's facilitator submits it and pays the gas, so the
// payer needs no OKB. Under the transfer fallback, the wallet sends the USD₮0 transfer itself.
import { erc20Abi, getAddress, isAddressEqual, publicActions, toHex, type Address, type WalletClient } from "viem";
import { xLayer } from "viem/chains";
import type { ExactPaymentPayload, PaymentRequirements, TransferPaymentPayload } from "../payments/x402";

export const TRANSFER_WITH_AUTHORIZATION_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" }
  ]
} as const;

// Under the transfer fallback the money moves before Flusso sees it, and Flusso accepts a transfer only
// from the signed-in wallet, so one from any other account is stopped before it is sent.
export function requireSignedInWallet(connected: Address, signedIn: string): void {
  if (!isAddressEqual(connected, getAddress(signedIn))) {
    throw new Error(`Switch your wallet to ${getAddress(signedIn)}, the account you signed in with: Flusso accepts the transfer only from it.`);
  }
}

function checkRequirements(requirements: PaymentRequirements) {
  if (requirements.scheme !== "exact") throw new Error("Flusso only takes exact payments.");
  if (requirements.network !== "eip155:196") throw new Error("Flusso is paid in USD₮0 on X Layer.");
}

function payerOf(wallet: WalletClient): Address {
  if (!wallet.account) throw new Error("Connect a wallet account first.");
  return getAddress(wallet.account.address);
}

export async function signPayment(wallet: WalletClient, requirements: PaymentRequirements, now: number = Date.now()): Promise<ExactPaymentPayload> {
  checkRequirements(requirements);
  const from = payerOf(wallet);
  const seconds = Math.floor(now / 1000);
  const nonce = toHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const validAfter = BigInt(seconds - 60);
  const validBefore = BigInt(seconds + requirements.maxTimeoutSeconds);
  const to = getAddress(requirements.payTo);
  const value = BigInt(requirements.amount);
  const signature = await wallet.signTypedData({
    account: wallet.account ?? from,
    domain: { name: requirements.extra.name, version: requirements.extra.version, chainId: xLayer.id, verifyingContract: getAddress(requirements.asset) },
    types: TRANSFER_WITH_AUTHORIZATION_TYPES,
    primaryType: "TransferWithAuthorization",
    message: { from, to, value, validAfter, validBefore, nonce }
  });
  return {
    x402Version: 2,
    accepted: requirements,
    payload: { signature, authorization: { from, to, value: value.toString(), validAfter: validAfter.toString(), validBefore: validBefore.toString(), nonce } }
  };
}

// The fallback: send exactly the fee in USD₮0, wait until it is on chain, and hand over its hash.
export async function sendTransferPayment(wallet: WalletClient, requirements: PaymentRequirements): Promise<TransferPaymentPayload> {
  checkRequirements(requirements);
  const from = payerOf(wallet);
  const hash = await wallet.writeContract({
    account: wallet.account ?? from,
    chain: xLayer,
    address: getAddress(requirements.asset),
    abi: erc20Abi,
    functionName: "transfer",
    args: [getAddress(requirements.payTo), BigInt(requirements.amount)]
  });
  const receipt = await wallet.extend(publicActions).waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The USD₮0 transfer failed on X Layer.");
  return { x402Version: 2, accepted: requirements, payload: { transaction: hash } };
}
