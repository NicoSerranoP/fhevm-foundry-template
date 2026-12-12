import { createConfig } from "wagmi";
import { sepolia } from "wagmi/chains";
import { injected } from "wagmi/connectors";

import { demoConnector } from "../demo/connector";
import { appTransport } from "./rpc";

// The RPC list lives in rpc.ts so the keeper's Web Worker can share it without loading wagmi
export { RPC_URL } from "./rpc";

export const chain = sepolia;

export const wagmiConfig = createConfig({
  chains: [sepolia],
  // EIP-6963 discovery adds one connector per installed wallet; `injected()` covers wallets that don't announce.
  // The demo walkthrough's throwaway account is a connector too (src/demo/), hidden from the wallet list.
  connectors: [injected(), demoConnector()],
  transports: {
    [sepolia.id]: appTransport(),
  },
  batch: { multicall: true },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
