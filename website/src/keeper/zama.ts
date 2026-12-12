// The keeper's one use of the Zama SDK: public decryption of a batch total through Zama's relayer. The caller
// picks the relayer transport, `web()` in the browser worker and `node()` in Node, so this file stays importable
// from both. Public decryption needs no signer and no permit.
import { createConfig, memoryStorage, ZamaSDK, type RelayerConfig } from "@zama-fhe/sdk";
import { sepolia as sepoliaFhe } from "@zama-fhe/sdk/chains";
import { ViemProvider } from "@zama-fhe/sdk/viem";

import type { KeeperPublicClient, PublicDecrypt } from "./types.ts";

/** A Zama SDK on Sepolia for public decryption only, and the `publicDecrypt` the keeper takes */
export function createPublicDecrypt(options: { publicClient: KeeperPublicClient; rpcUrl: string; relayer: RelayerConfig }) {
  const config = createConfig({
    chains: [{ ...sepoliaFhe, network: options.rpcUrl }],
    provider: new ViemProvider({ publicClient: options.publicClient }),
    storage: memoryStorage,
    relayers: { [sepoliaFhe.id]: options.relayer },
    telemetry: "off",
  });
  const sdk = new ZamaSDK(config);
  const publicDecrypt: PublicDecrypt = async (handles) => {
    const { clearValues, decryptionProof } = await sdk.decryption.decryptPublicValues(handles);
    return { clearValues, decryptionProof };
  };
  return { sdk, publicDecrypt };
}
