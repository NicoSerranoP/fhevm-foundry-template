import { useCallback } from "react";
import { encodeAbiParameters, pad, parseAbiParameters, zeroAddress, type Hex } from "viem";
import { useAccount, useReadContract, useReadContracts } from "wagmi";
import { readContract } from "wagmi/actions";

import { batchRequestManagerAbi, hubAbi, hubRegistryAbi, shareClassManagerAbi } from "../abi/generated";
import { CENTRIFUGE_GAS_VALUE, pool } from "../config/deployment";
import { wagmiConfig } from "../config/wagmi";
import type { ActionContext } from "./useAction";
import { useContractTx } from "./useContractTx";

/** BatchRequestManager's ManagerAction enum */
const Action = { ApproveDeposits: 1, ApproveRedeems: 2, IssueShares: 3, RevokeShares: 4 } as const;

const brm = { address: pool.batchRequestManager, abi: batchRequestManagerAbi } as const;
const ids = [pool.poolId, pool.shareClassId, pool.assetId] as const;
/** Centrifuge addresses its manager calls' target as `CastLib.toBytes32(address)` */
const target = pad(pool.batchRequestManager, { dir: "right", size: 32 });

/** Whether the connected wallet manages the pool. This replica's manager is an EOA, which is what makes a demo possible. */
export function useIsPoolManager() {
  const { address } = useAccount();
  const read = useReadContract({
    address: pool.hubRegistry,
    abi: hubRegistryAbi,
    functionName: "manager",
    args: [pool.poolId, address ?? zeroAddress],
    query: { enabled: !!address },
  });
  return read.data === true;
}

export function usePoolQueues(enabled: boolean) {
  const reads = useReadContracts({
    contracts: [
      { ...brm, functionName: "pendingDeposit", args: ids },
      { ...brm, functionName: "pendingRedeem", args: ids },
      { address: pool.shareClassManager, abi: shareClassManagerAbi, functionName: "pricePoolPerShare", args: [pool.poolId, pool.shareClassId] },
    ],
    query: { enabled, refetchInterval: 10_000 },
  });
  return {
    /** Assets (6 decimals) waiting for the manager's approval, every investor of the pool together */
    pendingDeposit: reads.data?.[0]?.result as bigint | undefined,
    /** Shares (18 decimals) waiting for the manager's approval */
    pendingRedeem: reads.data?.[1]?.result as bigint | undefined,
    /** Pool currency (18 decimals) per share */
    sharePrice: (reads.data?.[2]?.result as readonly [bigint, bigint] | undefined)?.[0],
  };
}

/**
 * The pool manager's side of an ERC-7540 request, as script/sepolia/PoolManager.s.sol sends it: each step is a
 * `Hub.managerCall` carrying a BatchRequestManager payload for the current epoch.
 */
export function useManagerActions() {
  const send = useContractTx();
  const { address } = useAccount();

  const managerCall = useCallback(
    (ctx: ActionContext, payload: Hex, value: bigint) =>
      send(ctx, {
        address: pool.hub,
        abi: hubAbi,
        functionName: "managerCall",
        args: [pool.poolId, pool.centrifugeId, target, payload, 0n, value, address!],
        value,
      }),
    [send, address],
  );

  const approveDeposits = useCallback(
    async (ctx: ActionContext, assets: bigint) => {
      ctx.step("Reading the epoch…");
      const [epoch, price] = await Promise.all([
        readContract(wagmiConfig, { ...brm, functionName: "nowDepositEpoch", args: ids }),
        readContract(wagmiConfig, { address: pool.hub, abi: hubAbi, functionName: "pricePoolPerAsset", args: ids }),
      ]);
      const payload = encodeAbiParameters(parseAbiParameters("uint8, bytes16, uint128, uint32, uint128, uint128, address"), [
        Action.ApproveDeposits, pool.shareClassId, pool.assetId, epoch, assets, price, address!,
      ]);
      return managerCall(ctx, payload, CENTRIFUGE_GAS_VALUE);
    },
    [managerCall, address],
  );

  const issueShares = useCallback(
    async (ctx: ActionContext) => {
      ctx.step("Reading the epoch…");
      const [epoch, [price]] = await Promise.all([
        readContract(wagmiConfig, { ...brm, functionName: "nowIssueEpoch", args: ids }),
        readContract(wagmiConfig, { address: pool.shareClassManager, abi: shareClassManagerAbi, functionName: "pricePoolPerShare", args: [pool.poolId, pool.shareClassId] }),
      ]);
      const payload = encodeAbiParameters(parseAbiParameters("uint8, bytes16, uint128, uint32, uint128, uint128, address"), [
        Action.IssueShares, pool.shareClassId, pool.assetId, epoch, price, 0n, address!,
      ]);
      return managerCall(ctx, payload, CENTRIFUGE_GAS_VALUE);
    },
    [managerCall, address],
  );

  const approveRedeems = useCallback(
    async (ctx: ActionContext, shares: bigint) => {
      ctx.step("Reading the epoch…");
      const [epoch, price] = await Promise.all([
        readContract(wagmiConfig, { ...brm, functionName: "nowRedeemEpoch", args: ids }),
        readContract(wagmiConfig, { address: pool.hub, abi: hubAbi, functionName: "pricePoolPerAsset", args: ids }),
      ]);
      const payload = encodeAbiParameters(parseAbiParameters("uint8, bytes16, uint128, uint32, uint128, uint128"), [
        Action.ApproveRedeems, pool.shareClassId, pool.assetId, epoch, shares, price,
      ]);
      // Approving redemptions sends no message back to the spoke, so it carries no gas payment
      return managerCall(ctx, payload, 0n);
    },
    [managerCall],
  );

  const revokeShares = useCallback(
    async (ctx: ActionContext) => {
      ctx.step("Reading the epoch…");
      const [epoch, [price]] = await Promise.all([
        readContract(wagmiConfig, { ...brm, functionName: "nowRevokeEpoch", args: ids }),
        readContract(wagmiConfig, { address: pool.shareClassManager, abi: shareClassManagerAbi, functionName: "pricePoolPerShare", args: [pool.poolId, pool.shareClassId] }),
      ]);
      const payload = encodeAbiParameters(parseAbiParameters("uint8, bytes16, uint128, uint32, uint128, uint128, address"), [
        Action.RevokeShares, pool.shareClassId, pool.assetId, epoch, price, 0n, address!,
      ]);
      return managerCall(ctx, payload, CENTRIFUGE_GAS_VALUE);
    },
    [managerCall, address],
  );

  /** Moves the share price the next issuance or revocation uses: how the pool's yield reaches redemptions */
  const updateSharePrice = useCallback(
    async (ctx: ActionContext, price: bigint) => {
      await send(
        ctx,
        { address: pool.hub, abi: hubAbi, functionName: "updateSharePrice", args: [pool.poolId, pool.shareClassId, price] },
        { confirm: "Confirm the new price (1 of 2)…" },
      );
      return send(
        ctx,
        {
          address: pool.hub,
          abi: hubAbi,
          functionName: "notifySharePrice",
          args: [pool.poolId, pool.shareClassId, pool.centrifugeId, address!],
          value: CENTRIFUGE_GAS_VALUE,
        },
        { confirm: "Confirm publishing it to the vault (2 of 2)…" },
      );
    },
    [send, address],
  );

  return { approveDeposits, issueShares, approveRedeems, revokeShares, updateSharePrice };
}
