import { zeroAddress } from "viem";
import { useAccount, useBalance, useReadContracts } from "wagmi";

import { asyncVaultAbi, usdcAbi } from "../abi/generated";
import { pool } from "../config/deployment";

/** The Centrifuge pool's public figures and the user's public wallet */
export function usePool() {
  const { address } = useAccount();
  const reads = useReadContracts({
    contracts: [
      { address: pool.vault, abi: asyncVaultAbi, functionName: "pricePerShare" },
      { address: pool.vault, abi: asyncVaultAbi, functionName: "priceLastUpdated" },
      { address: pool.usdc, abi: usdcAbi, functionName: "balanceOf", args: [pool.vault] },
      { address: pool.usdc, abi: usdcAbi, functionName: "balanceOf", args: [address ?? zeroAddress] },
    ],
    query: { refetchInterval: 15_000 },
  });
  const eth = useBalance({ address, query: { enabled: !!address, refetchInterval: 30_000 } });

  return {
    /** USDC (6 decimals) per whole share token */
    pricePerShare: reads.data?.[0]?.result,
    priceLastUpdated: reads.data?.[1]?.result,
    usdcInPool: reads.data?.[2]?.result,
    usdcBalance: address ? reads.data?.[3]?.result : undefined,
    ethBalance: eth.data?.value,
    isLoading: reads.isLoading,
  };
}
