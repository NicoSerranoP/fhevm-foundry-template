import { useQuery } from "@tanstack/react-query";
import { decodeEventLog, parseAbiItem, type Address, type Hex, type Log } from "viem";

import { batcherAbi } from "../abi/generated";
import { confidentialVault, pool, type Side } from "../config/deployment";
import { demoPublicClient } from "./clients";
import type { DemoSession } from "./session";
import type { SideStep } from "./steps";

/** Centrifuge's events for the pool manager's steps and the fulfilment's delivery (IBatchRequestManager, IAsyncVault) */
const MANAGER_EVENTS = [
  parseAbiItem(
    "event ApproveDeposits(uint64 indexed poolId, bytes16 indexed shareClassId, uint128 indexed assetId, uint32 epochId, uint128 approvedPoolAmount, uint128 approvedAssetAmount, uint128 pendingAssetAmount)",
  ),
  parseAbiItem(
    "event ApproveRedeems(uint64 indexed poolId, bytes16 indexed shareClassId, uint128 indexed assetId, uint32 epochId, uint128 approvedShareAmount, uint128 pendingShareAmount)",
  ),
  parseAbiItem(
    "event IssueShares(uint64 indexed poolId, bytes16 indexed shareClassId, uint128 indexed assetId, uint32 epochId, uint128 pricePoolPerShare, uint128 priceAssetPerShare, uint128 issuedShareAmount)",
  ),
  parseAbiItem(
    "event RevokeShares(uint64 indexed poolId, bytes16 indexed shareClassId, uint128 indexed assetId, uint32 epochId, uint128 pricePoolPerShare, uint128 priceAssetPerShare, uint128 approvedShareAmount, uint128 payoutAssetAmount, uint128 payoutPoolAmount)",
  ),
] as const;

const VAULT_EVENTS = [
  parseAbiItem("event DepositClaimable(address indexed controller, uint256 indexed requestId, uint256 assets, uint256 shares)"),
  parseAbiItem("event RedeemClaimable(address indexed controller, uint256 indexed requestId, uint256 assets, uint256 shares)"),
] as const;

/** Public RPCs cap eth_getLogs ranges; a demo run spans a few hundred blocks */
const MAX_RANGE = 45_000n;

interface Found {
  hash: Hex;
  block: bigint;
  index: number;
}

/** For each side, the transaction behind each step of the demo's batch, from chain events */
export type DemoTxLinks = Record<Side, Partial<Record<SideStep, Hex>>>;

export interface DemoLogs {
  links: DemoTxLinks;
  /** Whether the throwaway account claimed / quit the side's batch, per the batcher's events */
  claimed: Record<Side, boolean>;
  quit: Record<Side, boolean>;
  /** The latest block the logs cover */
  toBlock?: bigint;
}

const empty = (): DemoLogs => ({
  links: { deposit: {}, redeem: {} },
  claimed: { deposit: false, redeem: false },
  quit: { deposit: false, redeem: false },
});

const at = (log: Log): Found => ({ hash: log.transactionHash!, block: log.blockNumber!, index: log.logIndex ?? 0 });
const after = (a: Found, b?: Found) => !b || a.block > b.block || (a.block === b.block && a.index > b.index);

async function readLogs(session: DemoSession): Promise<DemoLogs> {
  const vault = confidentialVault!;
  const result = empty();
  const latest = await demoPublicClient.getBlockNumber();
  const start = BigInt(session.startBlock);
  const fromBlock = latest - start > MAX_RANGE ? latest - MAX_RANGE : start;
  const batchers: Record<Side, Address> = { deposit: vault.depositBatcher, redeem: vault.redeemBatcher };

  const [batcherLogs, managerLogs, vaultLogs] = await Promise.all([
    demoPublicClient.getLogs({ address: [batchers.deposit, batchers.redeem], fromBlock, toBlock: latest }),
    demoPublicClient.getLogs({ address: pool.batchRequestManager, events: MANAGER_EVENTS, fromBlock, toBlock: latest }),
    demoPublicClient.getLogs({ address: pool.vault, events: VAULT_EVENTS, fromBlock, toBlock: latest }),
  ]);
  const account = session.address.toLowerCase();

  for (const side of ["deposit", "redeem"] as Side[]) {
    const record = session.sides[side];
    if (!record) continue;
    const batchId = BigInt(record.batchId);
    const links = result.links[side];
    let requested: Found | undefined;
    for (const log of batcherLogs) {
      if (log.address.toLowerCase() !== batchers[side].toLowerCase()) continue;
      let event;
      try {
        event = decodeEventLog({ abi: batcherAbi, data: log.data, topics: log.topics });
      } catch {
        continue;
      }
      const args = event.args as { batchId?: bigint; account?: Address };
      if (args.batchId !== batchId) continue;
      const mine = args.account?.toLowerCase() === account;
      switch (event.eventName) {
        case "Joined":
          if (mine) links.join = log.transactionHash!;
          break;
        case "BatchDispatched":
          links.dispatch = log.transactionHash!;
          break;
        case "VaultRequested":
          links.decrypt = log.transactionHash!;
          requested = at(log);
          break;
        case "BatchFinalized":
        case "BatchCanceled":
          links.settle = log.transactionHash!;
          break;
        case "Claimed":
          if (mine) {
            links.claim = log.transactionHash!;
            result.claimed[side] = true;
          }
          break;
        case "Quit":
          if (mine) result.quit[side] = true;
          break;
      }
    }
    if (!requested) continue;

    // The pool manager's steps and the delivery for this request: the first of each after the request
    const approveName = side === "deposit" ? "ApproveDeposits" : "ApproveRedeems";
    const fulfilName = side === "deposit" ? "IssueShares" : "RevokeShares";
    const mineInPool = managerLogs.filter((l) => (l.args as { poolId?: bigint }).poolId === pool.poolId);
    const approve = mineInPool.find((l) => l.eventName === approveName && after(at(l), requested));
    if (!approve) continue;
    links.approve = approve.transactionHash!;
    const fulfil = mineInPool.find((l) => l.eventName === fulfilName && after(at(l), at(approve)));
    if (!fulfil) continue;
    links.fulfil = fulfil.transactionHash!;
    const deliverName = side === "deposit" ? "DepositClaimable" : "RedeemClaimable";
    const deliver = vaultLogs.find(
      (l) =>
        l.eventName === deliverName &&
        (l.args as { controller?: Address }).controller?.toLowerCase() === batchers[side].toLowerCase() &&
        after(at(l), at(fulfil)),
    );
    if (deliver) links.deliver = deliver.transactionHash!;
  }
  result.toBlock = latest;
  return result;
}

/** The demo's batches as the chain's events tell them, refreshed every 15 s while a side is under way */
export function useDemoLogs(session: DemoSession | undefined) {
  const ids = session ? Object.values(session.sides).map((s) => s?.batchId) : [];
  return useQuery({
    queryKey: ["demo-logs", session?.id, ...ids],
    enabled: !!session && !!confidentialVault && ids.length > 0,
    refetchInterval: session?.status === "done" ? false : 15_000,
    queryFn: () => readLogs(session!),
    placeholderData: (previous) => previous,
  });
}
