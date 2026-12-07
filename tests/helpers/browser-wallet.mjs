// A pretend browser wallet (EIP-1193). It signs with Hardhat's public test key #4, reaches no network,
// and answers the requests Flusso makes of a wallet. Any other request fails, so none goes unnoticed.
import { hexToString, numberToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const TEST_PAYER = privateKeyToAccount("0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a");
const X_LAYER = 196;

export function browserWallet({ chainId = X_LAYER, knowsXLayer = true } = {}) {
  const calls = [];
  const transactionHash = "0x" + "ab".repeat(32);
  const wallet = {
    chainId,
    transactionHash,
    // The parameters of the first call to a method, or null if it was never called.
    asked: (method) => calls.find((call) => call.method === method)?.params ?? null,
    async request({ method, params = [] }) {
      calls.push({ method, params });
      switch (method) {
        // Real wallets often answer in lowercase.
        case "eth_requestAccounts": return [TEST_PAYER.address.toLowerCase()];
        case "eth_chainId": return numberToHex(wallet.chainId);
        case "wallet_switchEthereumChain":
          if (!knowsXLayer) throw Object.assign(new Error("Unrecognized chain ID"), { code: 4902 });
          wallet.chainId = Number(params[0].chainId);
          return null;
        case "wallet_addEthereumChain":
          knowsXLayer = true;
          return null;
        case "personal_sign": return TEST_PAYER.signMessage({ message: hexToString(params[0]) });
        case "eth_signTypedData_v4": return TEST_PAYER.signTypedData(JSON.parse(params[1]));
        case "eth_sendTransaction": return transactionHash;
        case "eth_blockNumber": return numberToHex(100);
        case "eth_getTransactionReceipt":
          return {
            transactionHash, transactionIndex: "0x0", blockHash: "0x" + "cd".repeat(32), blockNumber: numberToHex(100),
            from: TEST_PAYER.address, to: null, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1",
            contractAddress: null, logs: [], logsBloom: "0x" + "00".repeat(256), status: "0x1", type: "0x2"
          };
        default: throw new Error("the pretend wallet was asked for " + method);
      }
    }
  };
  return wallet;
}
