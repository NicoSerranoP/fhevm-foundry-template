// The calls the keeper sends. The pool manager's are `Hub.managerCall`s carrying BatchRequestManager payloads,
// encoded exactly as src/hooks/useManager.ts and script/sepolia/PoolManager.s.sol encode them.
import { encodeAbiParameters, pad, parseAbiParameters, type Abi, type Address, type Hex } from "viem";

import { batchRequestManagerAbi, batcherAbi, hubAbi, shareClassManagerAbi } from "../abi/generated.ts";
import { investorKey } from "./reads.ts";
import type { KeeperAddresses, KeeperPublicClient, Side } from "./types.ts";

/** What PoolManager.s.sol sends to pay Centrifuge's same-chain message gas; the hub refunds what it doesn't use */
export const CENTRIFUGE_GAS_VALUE = 4_000_000n;

/** BatchRequestManager's ManagerAction enum */
const ManagerAction = { ApproveDeposits: 1, ApproveRedeems: 2, IssueShares: 3, RevokeShares: 4 } as const;

/** A contract call, ready to simulate and send */
export interface ContractCall {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
  value?: bigint;
}

export const dispatchBatch = (batcher: Address): ContractCall => ({
  address: batcher,
  abi: batcherAbi,
  functionName: "dispatchBatch",
  args: [],
});

/** The batcher's callback: the first one requests the batch total from the vault, the second settles the batch */
export const dispatchBatchCallback = (batcher: Address, batchId: bigint, cleartext: bigint, proof: Hex): ContractCall => ({
  address: batcher,
  abi: batcherAbi,
  functionName: "dispatchBatchCallback",
  args: [batchId, cleartext, proof],
});

/** BatchRequestManager.notifyDeposit/notifyRedeem for a batcher: open to anyone, pays Centrifuge's message gas */
export async function notify(
  client: KeeperPublicClient,
  a: KeeperAddresses,
  side: Side,
  batcher: Address,
  refund: Address,
): Promise<ContractCall> {
  const key = investorKey(batcher);
  const brm = { address: a.batchRequestManager, abi: batchRequestManagerAbi } as const;
  const maxClaims = await client.readContract({
    ...brm,
    functionName: side === "deposit" ? "maxDepositClaims" : "maxRedeemClaims",
    args: [a.poolId, a.shareClassId, key, a.assetId],
  });
  return {
    ...brm,
    functionName: side === "deposit" ? "notifyDeposit" : "notifyRedeem",
    args: [a.poolId, a.shareClassId, a.assetId, BigInt(key), maxClaims, refund],
    value: CENTRIFUGE_GAS_VALUE,
  };
}

const managerCall = (a: KeeperAddresses, payload: Hex, value: bigint, refund: Address): ContractCall => ({
  address: a.hub,
  abi: hubAbi,
  functionName: "managerCall",
  // Centrifuge addresses a manager call's target as `CastLib.toBytes32(address)`
  args: [a.poolId, a.centrifugeId, pad(a.batchRequestManager, { dir: "right", size: 32 }), payload, 0n, value, refund],
  value,
});

const ids = (a: KeeperAddresses) => [a.poolId, a.shareClassId, a.assetId] as const;

/**
 * Approves every pending deposit of the pool (assets, 6 decimals) for the current deposit epoch, at the hub's asset
 * price; null when nothing is pending
 */
export async function approveDeposits(client: KeeperPublicClient, a: KeeperAddresses, refund: Address) {
  const brm = { address: a.batchRequestManager, abi: batchRequestManagerAbi } as const;
  const [assets, epoch, price] = await Promise.all([
    client.readContract({ ...brm, functionName: "pendingDeposit", args: ids(a) }),
    client.readContract({ ...brm, functionName: "nowDepositEpoch", args: ids(a) }),
    client.readContract({ address: a.hub, abi: hubAbi, functionName: "pricePoolPerAsset", args: ids(a) }),
  ]);
  if (assets === 0n) return null;
  const payload = encodeAbiParameters(parseAbiParameters("uint8, bytes16, uint128, uint32, uint128, uint128, address"), [
    ManagerAction.ApproveDeposits, a.shareClassId, a.assetId, epoch, assets, price, refund,
  ]);
  return managerCall(a, payload, CENTRIFUGE_GAS_VALUE, refund);
}

/** Issues shares for the next approved deposit epoch at the share class's current price (left as it is) */
export async function issueShares(client: KeeperPublicClient, a: KeeperAddresses, refund: Address) {
  const brm = { address: a.batchRequestManager, abi: batchRequestManagerAbi } as const;
  const [epoch, [price]] = await Promise.all([
    client.readContract({ ...brm, functionName: "nowIssueEpoch", args: ids(a) }),
    client.readContract({
      address: a.shareClassManager,
      abi: shareClassManagerAbi,
      functionName: "pricePoolPerShare",
      args: [a.poolId, a.shareClassId],
    }),
  ]);
  const payload = encodeAbiParameters(parseAbiParameters("uint8, bytes16, uint128, uint32, uint128, uint128, address"), [
    ManagerAction.IssueShares, a.shareClassId, a.assetId, epoch, price, 0n, refund,
  ]);
  return managerCall(a, payload, CENTRIFUGE_GAS_VALUE, refund);
}

/** Approves every pending redemption of the pool (shares, 18 decimals) for the current redeem epoch; null when none */
export async function approveRedeems(client: KeeperPublicClient, a: KeeperAddresses, refund: Address) {
  const brm = { address: a.batchRequestManager, abi: batchRequestManagerAbi } as const;
  const [shares, epoch, price] = await Promise.all([
    client.readContract({ ...brm, functionName: "pendingRedeem", args: ids(a) }),
    client.readContract({ ...brm, functionName: "nowRedeemEpoch", args: ids(a) }),
    client.readContract({ address: a.hub, abi: hubAbi, functionName: "pricePoolPerAsset", args: ids(a) }),
  ]);
  if (shares === 0n) return null;
  const payload = encodeAbiParameters(parseAbiParameters("uint8, bytes16, uint128, uint32, uint128, uint128"), [
    ManagerAction.ApproveRedeems, a.shareClassId, a.assetId, epoch, shares, price,
  ]);
  // Approving redemptions sends no message back to the spoke, so it carries no gas payment
  return managerCall(a, payload, 0n, refund);
}

/** Revokes shares for the next approved redeem epoch at the share class's current price (left as it is) */
export async function revokeShares(client: KeeperPublicClient, a: KeeperAddresses, refund: Address) {
  const brm = { address: a.batchRequestManager, abi: batchRequestManagerAbi } as const;
  const [epoch, [price]] = await Promise.all([
    client.readContract({ ...brm, functionName: "nowRevokeEpoch", args: ids(a) }),
    client.readContract({
      address: a.shareClassManager,
      abi: shareClassManagerAbi,
      functionName: "pricePoolPerShare",
      args: [a.poolId, a.shareClassId],
    }),
  ]);
  const payload = encodeAbiParameters(parseAbiParameters("uint8, bytes16, uint128, uint32, uint128, uint128, address"), [
    ManagerAction.RevokeShares, a.shareClassId, a.assetId, epoch, price, 0n, refund,
  ]);
  return managerCall(a, payload, CENTRIFUGE_GAS_VALUE, refund);
}
