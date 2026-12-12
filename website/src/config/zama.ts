import { createConfig } from "@zama-fhe/react-sdk/wagmi";
import { sepolia as sepoliaFhe } from "@zama-fhe/sdk/chains";
import { web } from "@zama-fhe/sdk/web";

import { RPC_URL, wagmiConfig } from "./wagmi";

/**
 * The Zama SDK, on Sepolia's FHEVM deployment: Zama's testnet relayer (no API key), and the host-chain
 * reads on the app's own RPC. Encryption runs in a Web Worker, multi-threaded when the page is
 * cross-origin isolated (see the COOP/COEP headers in vite.config.ts).
 */
export const zamaConfig = createConfig({
  chains: [{ ...sepoliaFhe, network: RPC_URL }],
  wagmiConfig,
  relayers: { [sepoliaFhe.id]: web() },
  // Keep each account's privacy key when the app switches between the visitor's wallet and the demo account:
  // permits and decrypted values stay keyed by account, and the demo clears its own key when it ends
  clearCredentialsOnWalletChange: false,
});
