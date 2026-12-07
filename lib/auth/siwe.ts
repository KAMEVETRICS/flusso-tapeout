// Sign-in with an X Layer wallet (EIP-4361). The wallet is the identity: there is no password and no
// identity check. A plain wallet's signature is checked by recovery; a smart wallet's through the
// ERC-6492 validator on X Layer.
import { getAddress, isAddressEqual, recoverMessageAddress, type Address, type Hex, type PublicClient } from "viem";
import { createSiweMessage, parseSiweMessage, validateSiweMessage } from "viem/siwe";

export const SIWE_CHAIN_ID = 196;
export const LOGIN_STATEMENT = "Sign in to Flusso.";
// A login message is valid this long after it is issued; its nonce expires with it.
export const LOGIN_MINUTES = 10;

export function buildLoginMessage(p: { address: Address; nonce: string; domain: string; uri: string; issuedAt: Date }): string {
  return createSiweMessage({
    address: getAddress(p.address),
    chainId: SIWE_CHAIN_ID,
    domain: p.domain,
    nonce: p.nonce,
    uri: p.uri,
    version: "1",
    statement: LOGIN_STATEMENT,
    issuedAt: p.issuedAt,
    expirationTime: new Date(p.issuedAt.getTime() + LOGIN_MINUTES * 60_000)
  });
}

// The signing wallet, or null when the message is not a valid, unexpired Flusso login for this domain
// signed by its wallet. The nonce is used up only by a login that is otherwise valid.
export async function verifyLogin(p: {
  message: string;
  signature: Hex;
  expectedDomain: string;
  consumeNonce: (nonce: string) => Promise<boolean>;
  client: Pick<PublicClient, "verifySiweMessage">;
}): Promise<Address | null> {
  const parsed = parseSiweMessage(p.message);
  if (!parsed.address || !parsed.nonce || parsed.chainId !== SIWE_CHAIN_ID || parsed.statement !== LOGIN_STATEMENT) return null;
  if (!validateSiweMessage({ message: parsed, domain: p.expectedDomain, time: new Date() })) return null;
  const address = getAddress(parsed.address);

  const signedByWallet = await recoverMessageAddress({ message: p.message, signature: p.signature })
    .then((signer) => isAddressEqual(signer, address))
    .catch(() => false);
  const valid = signedByWallet || await p.client.verifySiweMessage({ message: p.message, signature: p.signature, domain: p.expectedDomain });
  if (!valid) return null;
  return (await p.consumeNonce(parsed.nonce)) ? address : null;
}
