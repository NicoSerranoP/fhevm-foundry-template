// Chain reads for the keeper: everything public about both batchers, in two multicalls per tick, turned into the
// same stages the app's batch board shows (src/lib/batch.ts).
import { pad, type Abi, type Address, type ContractFunctionParameters, type Hex } from "viem";

import { asyncVaultAbi, batchRequestManagerAbi, batcherAbi, hubRegistryAbi } from "../abi/generated.ts";
import { BatchState, stageOf, type BatchInfo, type BatchStateValue, type Stage, type VaultPosition } from "../lib/batch.ts";
import type { KeeperAddresses, KeeperPublicClient, Side } from "./types.ts";

/** Centrifuge keys investors by `CastLib.toBytes32(address)`: the address in the high 20 bytes */
export const investorKey = (address: Address): Hex => pad(address, { dir: "right", size: 32 });

/** An uninitialized FHE handle: a batch nobody joined */
const isInitialized = (handle: Hex | undefined) => !!handle && BigInt(handle) !== 0n;

const multicall3Abi = [
  {
    type: "function",
    name: "getCurrentBlockTimestamp",
    inputs: [],
    outputs: [{ name: "timestamp", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getEthBalance",
    inputs: [{ name: "addr", type: "address" }],
    outputs: [{ name: "balance", type: "uint256" }],
    stateMutability: "view",
  },
] as const;

/** One read of a multicall. Loosely typed: viem's multicall types do not survive lists this mixed. */
interface Read {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
}

const multicall = (client: KeeperPublicClient, contracts: Read[]) =>
  client.multicall({ allowFailure: false, contracts: contracts as unknown as ContractFunctionParameters[] }) as Promise<unknown[]>;

export const batcherOf = (a: KeeperAddresses, side: Side): Address => (side === "deposit" ? a.depositBatcher : a.redeemBatcher);

/** One batcher, as the keeper sees it */
export interface SideSnapshot {
  side: Side;
  batcher: Address;
  currentBatchId: bigint;
  /** The open batch */
  open: BatchInfo;
  readyAt: number;
  openEmpty: boolean;
  /** The batch at the vault: only ever the one before the open one, as dispatching waits for the previous to settle */
  inFlight?: BatchInfo;
  position: VaultPosition;
  /** The stage of the batch in flight if any, otherwise of the open one */
  stage: Stage;
  /** The batch `stage` is about */
  batchId: bigint;
}

/** The pool manager's queues at the hub, pool-wide (every investor of the share class) */
export interface ManagerSnapshot {
  pendingDeposit: bigint;
  pendingRedeem: bigint;
  nowDepositEpoch: number;
  nowIssueEpoch: number;
  nowRedeemEpoch: number;
  nowRevokeEpoch: number;
}

export interface ChainSnapshot {
  /** Chain time (latest block), unix seconds */
  now: number;
  /** The keeper's ETH balance, in wei */
  balance: bigint;
  sides: SideSnapshot[];
  manager: ManagerSnapshot;
  isManager: boolean;
}

/** Reads every side in `sides`, the hub's queues and whether `keeper` manages the pool */
export async function readChain(
  client: KeeperPublicClient,
  a: KeeperAddresses,
  sides: Side[],
  keeper: Address,
): Promise<ChainSnapshot> {
  const multicall3 = client.chain.contracts?.multicall3?.address;
  if (!multicall3) throw new Error(`No multicall3 address for chain ${client.chain.id}`);
  const brm = { address: a.batchRequestManager, abi: batchRequestManagerAbi } as const;
  const vault = { address: a.vault, abi: asyncVaultAbi } as const;
  const ids = [a.poolId, a.shareClassId, a.assetId] as const;

  // 1. The batchers' heads, the vault's position for each, the hub's queues
  const perSide = (side: Side): Read[] => {
    const batcher = batcherOf(a, side);
    const isDeposit = side === "deposit";
    return [
      { address: batcher, abi: batcherAbi, functionName: "currentBatchId" },
      isDeposit
        ? { ...vault, functionName: "pendingDepositRequest", args: [0n, batcher] }
        : { ...vault, functionName: "pendingRedeemRequest", args: [0n, batcher] },
      isDeposit ? { ...vault, functionName: "maxMint", args: [batcher] } : { ...vault, functionName: "maxWithdraw", args: [batcher] },
      isDeposit
        ? { ...vault, functionName: "claimableCancelDepositRequest", args: [0n, batcher] }
        : { ...vault, functionName: "claimableCancelRedeemRequest", args: [0n, batcher] },
      isDeposit
        ? { ...vault, functionName: "pendingCancelDepositRequest", args: [0n, batcher] }
        : { ...vault, functionName: "pendingCancelRedeemRequest", args: [0n, batcher] },
      {
        ...brm,
        functionName: isDeposit ? "maxDepositClaims" : "maxRedeemClaims",
        args: [a.poolId, a.shareClassId, investorKey(batcher), a.assetId],
      },
    ];
  };
  const HEAD = 6;
  const head = await multicall(client, [
    { address: multicall3, abi: multicall3Abi, functionName: "getCurrentBlockTimestamp" },
    { ...brm, functionName: "pendingDeposit", args: ids },
    { ...brm, functionName: "pendingRedeem", args: ids },
    { ...brm, functionName: "nowDepositEpoch", args: ids },
    { ...brm, functionName: "nowIssueEpoch", args: ids },
    { ...brm, functionName: "nowRedeemEpoch", args: ids },
    { ...brm, functionName: "nowRevokeEpoch", args: ids },
    { address: a.hubRegistry, abi: hubRegistryAbi, functionName: "manager", args: [a.poolId, keeper] },
    { address: multicall3, abi: multicall3Abi, functionName: "getEthBalance", args: [keeper] },
    ...sides.flatMap(perSide),
  ]);
  const now = Number(head[0] as bigint);
  const manager: ManagerSnapshot = {
    pendingDeposit: head[1] as bigint,
    pendingRedeem: head[2] as bigint,
    nowDepositEpoch: Number(head[3]),
    nowIssueEpoch: Number(head[4]),
    nowRedeemEpoch: Number(head[5]),
    nowRevokeEpoch: Number(head[6]),
  };
  const isManager = head[7] as boolean;
  const balance = head[8] as bigint;
  const heads = sides.map((side, i) => {
    const r = head.slice(9 + i * HEAD, 9 + (i + 1) * HEAD);
    return {
      side,
      batcher: batcherOf(a, side),
      currentBatchId: r[0] as bigint,
      position: {
        pending: r[1] as bigint,
        claimable: r[2] as bigint,
        cancelled: r[3] as bigint,
        cancelPending: r[4] as boolean,
        unnotifiedClaims: Number(r[5]),
      } satisfies VaultPosition,
    };
  });

  // 2. The open batch and the one before it, which is the only one that can be in flight
  const DETAIL = 7;
  const detail = await multicall(
    client,
    heads.flatMap(({ batcher, currentBatchId: cur }): Read[] => {
      const b = { address: batcher, abi: batcherAbi } as const;
      const prev = cur > 1n ? cur - 1n : cur;
      return [
        { ...b, functionName: "batchReadyAt", args: [cur] },
        { ...b, functionName: "totalDeposits", args: [cur] },
        { ...b, functionName: "batchState", args: [cur] },
        { ...b, functionName: "batchState", args: [prev] },
        { ...b, functionName: "requested", args: [prev] },
        { ...b, functionName: "unwrapRequestId", args: [prev] },
        { ...b, functionName: "cancelableAt", args: [prev] },
      ];
    }),
  );

  const snapshots = heads.map((h, i): SideSnapshot => {
    const r = detail.slice(i * DETAIL, (i + 1) * DETAIL);
    const readyAt = Number(r[0] as bigint);
    const openEmpty = !isInitialized(r[1] as Hex);
    const open = batch(h.currentBatchId, r[2] as number);
    const prev =
      h.currentBatchId > 1n
        ? batch(h.currentBatchId - 1n, r[3] as number, r[4] as boolean, r[5] as Hex, Number(r[6] as bigint))
        : undefined;
    const inFlight = prev?.state === BatchState.Dispatched ? prev : undefined;
    const stage = inFlight
      ? stageOf(inFlight, { now, vault: h.position })
      : stageOf(open, { now, readyAt, openEmpty });
    return { ...h, open, readyAt, openEmpty, inFlight, stage, batchId: inFlight?.id ?? open.id };
  });

  return { now, balance, sides: snapshots, manager, isManager };
}

function batch(id: bigint, state: number, requested = false, unwrapRequestId: Hex = "0x", cancelableAt = 0): BatchInfo {
  return {
    id,
    state: state as BatchStateValue,
    requested,
    exchangeRate: 0n,
    refundRate: 0n,
    cancelableAt,
    unwrapRequestId,
  };
}
