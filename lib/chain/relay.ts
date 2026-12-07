// Authority actions signed by the publisher's wallet (EIP-712) and relayed by Flusso, which pays the
// gas, so a publisher never needs OKB. Domain and types match chain/contracts/SiteKeeper.sol.
import type { Address, Hash, Hex, TypedDataDefinition } from "viem";
import { SITE_KEEPER_ABI } from "./abis";
import type { Operator } from "./operator";
import { XLAYER } from "./xlayer";

export type AuthorityAction = { kind: "SetRule"; circuitId: bigint } | { kind: "SetOperator"; operator: Address } | { kind: "WithdrawCircuit" };

const TYPES = {
  SetRule: [{ name: "circuitId", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }],
  SetOperator: [{ name: "operator", type: "address" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }],
  WithdrawCircuit: [{ name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }]
} as const;

export async function authorityTypedData(op: Operator, keeper: Address, action: AuthorityAction, deadline: bigint): Promise<TypedDataDefinition> {
  const authority = await op.read<Address>({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "authority" });
  const nonce = await op.read<bigint>({ address: keeper, abi: SITE_KEEPER_ABI, functionName: "nonces", args: [authority] });
  const domain = { name: "FlussoSiteKeeper", version: "1", chainId: XLAYER.chainId, verifyingContract: keeper };
  switch (action.kind) {
    case "SetRule":
      return { domain, types: { SetRule: TYPES.SetRule }, primaryType: "SetRule", message: { circuitId: action.circuitId, nonce, deadline } } as TypedDataDefinition;
    case "SetOperator":
      return { domain, types: { SetOperator: TYPES.SetOperator }, primaryType: "SetOperator", message: { operator: action.operator, nonce, deadline } } as TypedDataDefinition;
    case "WithdrawCircuit":
      return { domain, types: { WithdrawCircuit: TYPES.WithdrawCircuit }, primaryType: "WithdrawCircuit", message: { nonce, deadline } } as TypedDataDefinition;
  }
}

export async function relayAuthorityAction(op: Operator, keeper: Address, action: AuthorityAction, deadline: bigint, signature: Hex): Promise<Hash> {
  const call =
    action.kind === "SetRule"
      ? { functionName: "setRuleBySig", args: [action.circuitId, deadline, signature] }
      : action.kind === "SetOperator"
        ? { functionName: "setOperatorBySig", args: [action.operator, deadline, signature] }
        : { functionName: "withdrawCircuitBySig", args: [deadline, signature] };
  const { hash } = await op.send({ address: keeper, abi: SITE_KEEPER_ABI, ...call }, `relay ${action.kind}`);
  return hash;
}
