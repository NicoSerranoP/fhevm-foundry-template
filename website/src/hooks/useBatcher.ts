import { pad, type Hex } from "viem";
import { useAccount, useReadContracts } from "wagmi";

import { asyncVaultAbi, batchRequestManagerAbi, batcherAbi } from "../abi/generated";
import { pool, type SideConfig } from "../config/deployment";
import { BatchState, type BatchInfo, type BatchStateValue, type VaultPosition } from "../lib/batch";
import { isInitialized } from "../lib/format";

/** How many of the latest batches the app reads, for the user's history */
const WINDOW = 20;
const POLL_MS = 10_000;

/** Centrifuge keys investors by `CastLib.toBytes32(address)`: the address in the high 20 bytes */
export const investorKey = (address: Hex) => pad(address, { dir: "right", size: 32 });

/**
 * Everything public about one batcher, and the connected user's encrypted deposits in it: the open batch,
 * the one in flight at the vault, the latest batches, and the vault's position for the batcher.
 */
export function useBatcher(cfg: SideConfig) {
  const { address: account } = useAccount();
  const isDeposit = cfg.side === "deposit";
  const batcher = { address: cfg.batcher, abi: batcherAbi } as const;
  const vault = { address: pool.vault, abi: asyncVaultAbi } as const;

  const head = useReadContracts({
    contracts: [
      { ...batcher, functionName: "currentBatchId" },
      { ...batcher, functionName: "minBatchAge" },
      isDeposit
        ? { ...vault, functionName: "pendingDepositRequest", args: [0n, cfg.batcher] }
        : { ...vault, functionName: "pendingRedeemRequest", args: [0n, cfg.batcher] },
      isDeposit
        ? { ...vault, functionName: "maxMint", args: [cfg.batcher] }
        : { ...vault, functionName: "maxWithdraw", args: [cfg.batcher] },
      isDeposit
        ? { ...vault, functionName: "claimableCancelDepositRequest", args: [0n, cfg.batcher] }
        : { ...vault, functionName: "claimableCancelRedeemRequest", args: [0n, cfg.batcher] },
      {
        address: pool.batchRequestManager,
        abi: batchRequestManagerAbi,
        functionName: isDeposit ? "maxDepositClaims" : "maxRedeemClaims",
        args: [pool.poolId, pool.shareClassId, investorKey(cfg.batcher), pool.assetId],
      },
      isDeposit
        ? { ...vault, functionName: "pendingCancelDepositRequest", args: [0n, cfg.batcher] }
        : { ...vault, functionName: "pendingCancelRedeemRequest", args: [0n, cfg.batcher] },
      { ...batcher, functionName: "callbackDeadline" },
      { ...batcher, functionName: "owner" },
      { ...batcher, functionName: "minAssets" },
    ],
    query: { refetchInterval: POLL_MS },
  });

  const current = head.data?.[0]?.result as bigint | undefined;
  const first = current === undefined ? 1n : current > BigInt(WINDOW) ? current - BigInt(WINDOW) + 1n : 1n;
  const ids: bigint[] = [];
  if (current !== undefined) for (let id = first; id <= current; id++) ids.push(id);

  const perBatch = account ? 8 : 6;
  const detail = useReadContracts({
    contracts: [
      ...(current !== undefined
        ? [
            { ...batcher, functionName: "batchReadyAt", args: [current] } as const,
            { ...batcher, functionName: "totalDeposits", args: [current] } as const,
          ]
        : []),
      ...ids.flatMap((id) => [
        { ...batcher, functionName: "batchState", args: [id] } as const,
        { ...batcher, functionName: "requested", args: [id] } as const,
        { ...batcher, functionName: "exchangeRate", args: [id] } as const,
        { ...batcher, functionName: "unwrapRequestId", args: [id] } as const,
        { ...batcher, functionName: "refundRate", args: [id] } as const,
        { ...batcher, functionName: "cancelableAt", args: [id] } as const,
        ...(account
          ? [
              { ...batcher, functionName: "deposits", args: [id, account] } as const,
              { ...batcher, functionName: "refunded", args: [id, account] } as const,
            ]
          : []),
      ]),
    ],
    query: { enabled: current !== undefined, refetchInterval: POLL_MS },
  });

  const results = detail.data;
  const batches: BatchInfo[] = [];
  if (results && current !== undefined) {
    ids.forEach((id, i) => {
      const at = 2 + i * perBatch;
      const state = results[at]?.result as number | undefined;
      if (state === undefined) return;
      batches.push({
        id,
        state: state as BatchStateValue,
        requested: results[at + 1]?.result as boolean,
        exchangeRate: (results[at + 2]?.result as bigint) ?? 0n,
        unwrapRequestId: results[at + 3]?.result as Hex,
        refundRate: (results[at + 4]?.result as bigint) ?? 0n,
        cancelableAt: Number((results[at + 5]?.result as bigint) ?? 0n),
        deposit: account ? (results[at + 6]?.result as Hex | undefined) : undefined,
        refunded: account ? (results[at + 7]?.result as boolean | undefined) : undefined,
      });
    });
  }

  const readyAt = results?.[0]?.result as bigint | undefined;
  const openTotal = results?.[1]?.result as Hex | undefined;
  const claims = head.data?.[5]?.result as number | undefined;
  const position: VaultPosition | undefined =
    head.data?.[2]?.result !== undefined
      ? {
          pending: head.data[2].result as bigint,
          claimable: (head.data[3]?.result as bigint) ?? 0n,
          cancelled: (head.data[4]?.result as bigint) ?? 0n,
          cancelPending: (head.data[6]?.result as boolean) ?? false,
          unnotifiedClaims: claims ?? 0,
        }
      : undefined;

  const open = batches.find((b) => b.id === current);
  // One batch at a time is at the vault: the latest dispatched one
  const inFlight = [...batches].reverse().find((b) => b.state === BatchState.Dispatched);
  const lastSettled = [...batches]
    .reverse()
    .find((b) => b.state === BatchState.Finalized || b.state === BatchState.Canceled);

  return {
    cfg,
    currentBatchId: current,
    minBatchAge: head.data?.[1]?.result as bigint | undefined,
    /** How long the pool manager has to settle a request before anyone may cancel it, in seconds */
    callbackDeadline: head.data?.[7]?.result as bigint | undefined,
    /** The batcher's owner, who may cancel a request at any time */
    owner: head.data?.[8]?.result as Hex | undefined,
    /** The least value the batcher puts through the vault, in its asset (USDC, 6 decimals) */
    minAssets: head.data?.[9]?.result as bigint | undefined,
    readyAt: readyAt !== undefined ? Number(readyAt) : undefined,
    /** Whether anyone joined the open batch: its encrypted total stays uninitialized until someone does */
    openEmpty: openTotal !== undefined ? !isInitialized(openTotal) : undefined,
    open,
    inFlight,
    lastSettled,
    batches,
    position,
    isLoading: head.isLoading || detail.isLoading,
    error: head.error ?? detail.error,
  };
}

export type BatcherState = ReturnType<typeof useBatcher>;
