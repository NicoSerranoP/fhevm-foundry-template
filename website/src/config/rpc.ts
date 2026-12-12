import { fallback, http, type Transport } from "viem";

/** Public Sepolia RPCs that serve eth_call and eth_getLogs without a key, tried in order */
export const PUBLIC_RPCS = [
  "https://ethereum-sepolia-rpc.publicnode.com",
  "https://sepolia.gateway.tenderly.co",
  "https://1rpc.io/sepolia",
];

/** A dedicated RPC (VITE_SEPOLIA_RPC_URL) goes first. It ships in the bundle: use a key restricted to the app's origin. */
export const RPC_URL: string = import.meta.env.VITE_SEPOLIA_RPC_URL || PUBLIC_RPCS[0];

/** Every RPC the app reads from, the dedicated one first */
export const RPC_URLS: string[] = [...new Set([RPC_URL, ...PUBLIC_RPCS])];

/**
 * The app's transport: every request tries the dedicated RPC first, except eth_getLogs, which goes to the public
 * RPCs only. A dedicated RPC's free tier may cap log ranges far below what the app asks for (Alchemy's allows 10
 * blocks), and a request it rejects still counts against its rate limit.
 */
export function appTransport(): Transport {
  const reads = fallback(RPC_URLS.map((url) => http(url, { retryCount: 2 })));
  const logs = fallback(PUBLIC_RPCS.map((url) => http(url, { retryCount: 2 })));
  return (params) => {
    const main = reads(params);
    const logReader = logs(params);
    return {
      ...main,
      request: ((args) => (args.method === "eth_getLogs" ? logReader.request(args) : main.request(args))) as typeof main.request,
    };
  };
}
