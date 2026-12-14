import { zeroAddress } from "viem";
import { useAccount, useBalance, useReadContract, useReadContracts } from "wagmi";

import { asyncRequestManagerAbi, asyncVaultAbi, usdcAbi } from "../abi/generated";
import { pool } from "../config/deployment";

/** Where the pool's USDC sits, fixed for the life of the pool */
function usePoolEscrow() {
  const manager = useReadContract({
    address: pool.vault,
    abi: asyncVaultAbi,
    functionName: "baseManager",
    query: { staleTime: Infinity },
  });
  const escrow = useReadContract({
    address: manager.data,
    abi: asyncRequestManagerAbi,
    functionName: "poolEscrow",
    args: [pool.poolId],
    query: { enabled: !!manager.data, staleTime: Infinity },
  });
  return escrow.data;
}

/** The Centrifuge pool's public figures and the user's public wallet */
export function usePool() {
  const { address } = useAccount();
  const escrow = usePoolEscrow();
  const reads = useReadContracts({
    contracts: [
      { address: pool.vault, abi: asyncVaultAbi, functionName: "pricePerShare" },
      { address: pool.vault, abi: asyncVaultAbi, functionName: "priceLastUpdated" },
      { address: pool.usdc, abi: usdcAbi, functionName: "balanceOf", args: [address ?? zeroAddress] },
    ],
    query: { refetchInterval: 15_000 },
  });
  const escrowUsdc = useReadContract({
    address: pool.usdc,
    abi: usdcAbi,
    functionName: "balanceOf",
    args: [escrow ?? zeroAddress],
    query: { enabled: !!escrow, refetchInterval: 15_000 },
  });
  const eth = useBalance({ address, query: { enabled: !!address, refetchInterval: 30_000 } });

  return {
    /** USDC (6 decimals) per whole share token */
    pricePerShare: reads.data?.[0]?.result,
    priceLastUpdated: reads.data?.[1]?.result,
    usdcInPool: escrowUsdc.data,
    usdcBalance: address ? reads.data?.[2]?.result : undefined,
    ethBalance: eth.data?.value,
    isLoading: reads.isLoading,
  };
}
