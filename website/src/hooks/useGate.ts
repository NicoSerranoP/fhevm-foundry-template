import { useAccount } from "wagmi";

import { chain } from "../config/wagmi";
import { usePrivacyKey } from "./usePrivacyKey";

export type GateStep = "connect" | "switch" | "key" | "ready";

/** What the user must do before acting: connect, switch network, generate the privacy key, in that order */
export function useGate(): GateStep {
  const { isConnected, chainId } = useAccount();
  const key = usePrivacyKey();
  if (!isConnected) return "connect";
  if (chainId !== chain.id) return "switch";
  if (!key.ready) return "key";
  return "ready";
}
