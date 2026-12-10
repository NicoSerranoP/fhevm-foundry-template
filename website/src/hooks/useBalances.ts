import { useConfidentialBalance } from "@zama-fhe/react-sdk";
import { zeroAddress } from "viem";
import { useAccount } from "wagmi";

import { confidentialVault } from "../config/deployment";
import { usePrivacyKey } from "./usePrivacyKey";

/** The user's cUSDC and cShare balances, decrypted with their privacy key (and only once they have one) */
export function useConfidentialBalances() {
  const { address } = useAccount();
  const key = usePrivacyKey();
  const enabled = key.ready && !!confidentialVault;
  const cUSDC = useConfidentialBalance(
    { address: confidentialVault?.cUSDC ?? zeroAddress, account: address },
    { enabled, refetchInterval: 15_000 },
  );
  const cShare = useConfidentialBalance(
    { address: confidentialVault?.cShare ?? zeroAddress, account: address },
    { enabled, refetchInterval: 15_000 },
  );
  return {
    locked: !key.ready,
    // A failed refetch keeps the previous value in `data`: show nothing rather than a stale balance
    cUSDC: { value: cUSDC.isError ? undefined : cUSDC.data, loading: enabled && cUSDC.isLoading, failed: cUSDC.isError },
    cShare: { value: cShare.isError ? undefined : cShare.data, loading: enabled && cShare.isLoading, failed: cShare.isError },
  };
}

export type ConfidentialBalances = ReturnType<typeof useConfidentialBalances>;
