import { useQuery } from "@tanstack/react-query";
import { getAbiItem, type Address } from "viem";
import { usePublicClient } from "wagmi";

import { batcherAbi } from "../abi/generated";
import { confidentialVault } from "../config/deployment";

const joined = getAbiItem({ abi: batcherAbi, name: "Joined" });
const quit = getAbiItem({ abi: batcherAbi, name: "Quit" });

/** Public RPCs cap eth_getLogs at 50,000 blocks; a batch's joins sit in its last few days */
const MAX_RANGE = 45_000n;
const SECONDS_PER_BLOCK = 12;

/**
 * How many accounts are in a batch now: joins minus quits, from the batcher's public events. Who joins is
 * public, how much each one joins with is not; the more participants, the less the decrypted total says about
 * any one of them.
 */
export function useParticipants(batcher: Address, batchId: bigint | undefined, openedAt: number | undefined) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["participants", batcher, batchId?.toString()],
    enabled: !!client && batchId !== undefined && openedAt !== undefined,
    refetchInterval: 20_000,
    queryFn: async () => {
      const latest = await client!.getBlockNumber();
      const age = BigInt(Math.max(0, Math.floor(Date.now() / 1000) - openedAt!));
      const span = age / BigInt(SECONDS_PER_BLOCK) + 600n;
      const floor = confidentialVault?.deployBlock ?? 0n;
      const fromBlock = [latest - (span < MAX_RANGE ? span : MAX_RANGE), floor].reduce((a, b) => (a > b ? a : b));
      const [joins, quits] = await Promise.all([
        client!.getLogs({ address: batcher, event: joined, args: { batchId }, fromBlock, toBlock: latest }),
        client!.getLogs({ address: batcher, event: quit, args: { batchId }, fromBlock, toBlock: latest }),
      ]);
      const events = [...joins.map((l) => ({ l, join: true })), ...quits.map((l) => ({ l, join: false }))].sort(
        (a, b) =>
          Number(a.l.blockNumber - b.l.blockNumber) || (a.l.logIndex ?? 0) - (b.l.logIndex ?? 0),
      );
      const members = new Set<string>();
      for (const { l, join } of events) {
        const account = (l.args as { account?: Address }).account?.toLowerCase();
        if (!account) continue;
        if (join) members.add(account);
        else members.delete(account);
      }
      return members.size;
    },
  });
}
