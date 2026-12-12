import { createPublicClient, createWalletClient, keccak256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import { appTransport } from "../config/rpc";

/** The app's transport (the dedicated RPC first, logs on the public ones), for the demo's own clients outside wagmi */
const transport = appTransport;

export const demoPublicClient = createPublicClient({ chain: sepolia, transport: transport() });

/** A wallet client signing with `key` directly: the demo faucet, and the throwaway account outside wagmi */
export function walletFor(key: Hex) {
  return createWalletClient({ account: privateKeyToAccount(key), chain: sepolia, transport: transport() });
}

export type DemoWalletClient = ReturnType<typeof walletFor>;

/**
 * Signs locally, then broadcasts: the hash is known before the RPC answers, so a fallback RPC answering
 * "already known" for a transaction the first one took is a success, not a lost transaction.
 */
export async function sendSigned(
  wallet: DemoWalletClient,
  tx: { to: Hex; value?: bigint; data?: Hex; gas?: bigint; maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint },
  onHash?: (hash: Hex, nonce: number) => void,
): Promise<Hex> {
  const request = await wallet.prepareTransactionRequest(tx);
  const serialized = await wallet.signTransaction(request);
  const hash = keccak256(serialized);
  onHash?.(hash, request.nonce);
  try {
    await demoPublicClient.sendRawTransaction({ serializedTransaction: serialized });
  } catch (error) {
    if (!/already known|known transaction/i.test(String((error as Error)?.message))) throw error;
  }
  return hash;
}
