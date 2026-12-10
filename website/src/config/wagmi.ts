import { createConfig, fallback, http } from "wagmi";
import { sepolia } from "wagmi/chains";
import { injected } from "wagmi/connectors";

/** Public Sepolia RPCs that serve eth_call and eth_getLogs without a key, tried in order */
const PUBLIC_RPCS = [
  "https://ethereum-sepolia-rpc.publicnode.com",
  "https://sepolia.gateway.tenderly.co",
  "https://1rpc.io/sepolia",
];

/** A dedicated RPC (VITE_SEPOLIA_RPC_URL) goes first. It ships in the bundle: use a key restricted to the app's origin. */
export const RPC_URL: string = import.meta.env.VITE_SEPOLIA_RPC_URL || PUBLIC_RPCS[0];

export const chain = sepolia;

export const wagmiConfig = createConfig({
  chains: [sepolia],
  // EIP-6963 discovery adds one connector per installed wallet; `injected()` covers wallets that don't announce
  connectors: [injected()],
  transports: {
    [sepolia.id]: fallback([...new Set([RPC_URL, ...PUBLIC_RPCS])].map((url) => http(url, { retryCount: 2 }))),
  },
  batch: { multicall: true },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
