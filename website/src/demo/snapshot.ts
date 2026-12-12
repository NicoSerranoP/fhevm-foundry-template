import { usePendingUnshield } from "@zama-fhe/react-sdk";
import type { Hex } from "viem";
import { useAccount, useBalance, useConnections, useReadContract, useReadContracts } from "wagmi";

import { batchRequestManagerAbi, batcherAbi, usdcAbi } from "../abi/generated";
import { confidentialVault, pool, sideConfig, type Side } from "../config/deployment";
import { useConfidentialBalances } from "../hooks/useBalances";
import { useBatcher } from "../hooks/useBatcher";
import { useParticipants } from "../hooks/useParticipants";
import { usePrivacyKey } from "../hooks/usePrivacyKey";
import { useKeeperStatus, type KeeperStatus } from "../keeper/browser";
import type { BatchInfo, BatchStateValue, VaultPosition } from "../lib/batch";
import { CONNECTOR_ID } from "./config";
import { useDemoLogs, type DemoLogs } from "./events";
import type { DemoSession } from "./session";

export interface SideSnapshot {
  /** The demo's own batch, read directly (whatever the batcher's 20-batch window) */
  batch?: BatchInfo;
  /** When the demo's batch may be dispatched (unix s), while it is the open one */
  readyAt?: number;
  /** The batcher's batch at the vault, if any */
  inFlight?: BatchInfo;
  /** Where the vault stands for the batcher */
  position?: VaultPosition;
  /** The pool manager approved the current epoch and has not issued (revoked) it yet */
  approvedAwaitingFulfil?: boolean;
  /** Accounts in the demo's batch (joins minus quits) */
  participants?: number;
  minBatchAge?: number;
}

export interface DemoSnapshot {
  /** The demo connection is the app's current one, for the session's account */
  connected: boolean;
  /** The demo connection exists in wagmi (current or not) */
  demoConnectionExists: boolean;
  /** Whether a different wallet is the current connection */
  otherWalletCurrent: boolean;
  ethBalance?: bigint;
  usdcBalance?: bigint;
  /** Decrypted with the demo's privacy key; undefined until then */
  cUSDC?: bigint;
  cShare?: bigint;
  keyReady: boolean;
  /** Decrypting a confidential balance failed (it is retried every 15 s) */
  balanceFailed: boolean;
  pendingUnshield?: Hex | null;
  sides: Record<Side, SideSnapshot>;
  keeper: KeeperStatus;
  logs: DemoLogs;
  logsLoaded: boolean;
}

const POLL_MS = 8_000;

function useSide(side: Side, session: DemoSession | undefined) {
  const vault = confidentialVault!;
  const cfg = sideConfig(vault, side);
  const batcher = useBatcher(cfg);
  const record = session?.sides[side];
  const batchId = record ? BigInt(record.batchId) : undefined;
  const contract = { address: cfg.batcher, abi: batcherAbi } as const;
  const reads = useReadContracts({
    contracts:
      batchId === undefined || !session
        ? []
        : [
            { ...contract, functionName: "batchState", args: [batchId] },
            { ...contract, functionName: "requested", args: [batchId] },
            { ...contract, functionName: "exchangeRate", args: [batchId] },
            { ...contract, functionName: "unwrapRequestId", args: [batchId] },
            { ...contract, functionName: "refundRate", args: [batchId] },
            { ...contract, functionName: "cancelableAt", args: [batchId] },
            { ...contract, functionName: "batchReadyAt", args: [batchId] },
            { ...contract, functionName: "refunded", args: [batchId, session.address] },
          ],
    query: { enabled: batchId !== undefined, refetchInterval: POLL_MS },
  });
  const r = reads.data;
  const batch: BatchInfo | undefined =
    batchId !== undefined && r && r[0]?.status === "success"
      ? {
          id: batchId,
          state: r[0].result as BatchStateValue,
          requested: r[1]?.result as boolean,
          exchangeRate: (r[2]?.result as bigint) ?? 0n,
          unwrapRequestId: r[3]?.result as Hex,
          refundRate: (r[4]?.result as bigint) ?? 0n,
          cancelableAt: Number((r[5]?.result as bigint) ?? 0n),
          refunded: r[7]?.result as boolean | undefined,
        }
      : undefined;
  const readyAt = r?.[6]?.result !== undefined ? Number(r[6].result as bigint) : undefined;
  const minBatchAge = batcher.minBatchAge !== undefined ? Number(batcher.minBatchAge) : undefined;
  const participants = useParticipants(
    cfg.batcher,
    batchId,
    readyAt !== undefined && minBatchAge !== undefined ? readyAt - minBatchAge : undefined,
  );
  return {
    batch,
    readyAt,
    inFlight: batcher.inFlight,
    position: batcher.position,
    participants: participants.data,
    minBatchAge,
  };
}

/** Everything the demo's state machine reads from the chain, refreshed by polling */
export function useDemoSnapshot(session: DemoSession | undefined): DemoSnapshot {
  const vault = confidentialVault!;
  const { address, connector } = useAccount();
  const connections = useConnections();
  const key = usePrivacyKey();
  const balances = useConfidentialBalances();
  const keeper = useKeeperStatus();
  const logs = useDemoLogs(session);

  const sessionAddress = session?.address;
  const connected =
    !!session && connector?.id === CONNECTOR_ID && address?.toLowerCase() === sessionAddress?.toLowerCase();
  const demoConnectionExists = connections.some((c) => c.connector.id === CONNECTOR_ID);

  const eth = useBalance({ address: sessionAddress, query: { enabled: !!sessionAddress, refetchInterval: POLL_MS } });
  const usdc = useReadContract({
    address: pool.usdc,
    abi: usdcAbi,
    functionName: "balanceOf",
    args: sessionAddress ? [sessionAddress] : undefined,
    query: { enabled: !!sessionAddress, refetchInterval: POLL_MS },
  });
  const brm = { address: pool.batchRequestManager, abi: batchRequestManagerAbi } as const;
  const ids = [pool.poolId, pool.shareClassId, pool.assetId] as const;
  const epochs = useReadContracts({
    contracts: [
      { ...brm, functionName: "nowDepositEpoch", args: ids },
      { ...brm, functionName: "nowIssueEpoch", args: ids },
      { ...brm, functionName: "nowRedeemEpoch", args: ids },
      { ...brm, functionName: "nowRevokeEpoch", args: ids },
    ],
    query: { enabled: !!session, refetchInterval: POLL_MS },
  });
  const e = epochs.data?.map((x) => (x.status === "success" ? Number(x.result) : undefined));
  const pendingUnshield = usePendingUnshield(vault.cUSDC, { enabled: connected && key.ready });

  const deposit = useSide("deposit", session);
  const redeem = useSide("redeem", session);

  return {
    connected,
    demoConnectionExists,
    otherWalletCurrent: !!connector && connector.id !== CONNECTOR_ID,
    ethBalance: eth.data?.value,
    usdcBalance: usdc.data as bigint | undefined,
    cUSDC: connected ? balances.cUSDC.value : undefined,
    cShare: connected ? balances.cShare.value : undefined,
    keyReady: connected && key.ready,
    balanceFailed: connected && (balances.cUSDC.failed || balances.cShare.failed),
    pendingUnshield: connected ? pendingUnshield.data : undefined,
    sides: {
      deposit: {
        ...deposit,
        approvedAwaitingFulfil: e?.[0] !== undefined && e?.[1] !== undefined ? e[1] < e[0] : undefined,
      },
      redeem: {
        ...redeem,
        approvedAwaitingFulfil: e?.[2] !== undefined && e?.[3] !== undefined ? e[3] < e[2] : undefined,
      },
    },
    keeper,
    logs: logs.data ?? { links: { deposit: {}, redeem: {} }, claimed: { deposit: false, redeem: false }, quit: { deposit: false, redeem: false } },
    logsLoaded: logs.data !== undefined,
  };
}
