import { useZamaSDK } from "@zama-fhe/react-sdk";
import { DecryptionFailedError, RelayerRequestFailedError } from "@zama-fhe/sdk";
import { useCallback } from "react";
import type { Hex } from "viem";
import { useAccount } from "wagmi";
import { readContract } from "wagmi/actions";

import { batchRequestManagerAbi, batcherAbi } from "../abi/generated";
import { CENTRIFUGE_GAS_VALUE, pool, type SideConfig } from "../config/deployment";
import { wagmiConfig } from "../config/wagmi";
import type { BatchInfo } from "../lib/batch";
import type { ActionContext } from "./useAction";
import { investorKey } from "./useBatcher";
import { useContractTx } from "./useContractTx";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The batch steps nobody owns. Dispatching, both settlement callbacks and pushing a fulfilled request to the
 * vault are permissionless, so any visitor can move a batch along, and so is cancelling a request the pool
 * manager left past its deadline; claim and quit act for the connected user.
 */
export function useBatchActions(cfg: SideConfig) {
  const sdk = useZamaSDK();
  const send = useContractTx();
  const { address: account } = useAccount();
  const batcherAddress = cfg.batcher;

  /** The KMS's public decryption of the batch aggregate, and its proof: the same pair serves both callbacks */
  const decryptAggregate = useCallback(
    async (ctx: ActionContext, handle: Hex) => {
      for (let attempt = 1; ; attempt++) {
        ctx.step(attempt === 1 ? "Decrypting the batch total…" : `Waiting for the Zama network (try ${attempt})…`);
        try {
          const { clearValues, decryptionProof } = await sdk.decryption.decryptPublicValues([handle]);
          const key = Object.keys(clearValues).find((k) => k.toLowerCase() === handle.toLowerCase()) as Hex;
          return { cleartext: BigInt(clearValues[key] as bigint), proof: decryptionProof };
        } catch (error) {
          // The KMS may not have the result right after the dispatch is mined
          const transient = error instanceof DecryptionFailedError || error instanceof RelayerRequestFailedError;
          if (!transient || attempt >= 5) throw error;
          await sleep(4000 * attempt);
        }
      }
    },
    [sdk],
  );

  const dispatch = useCallback(
    (ctx: ActionContext) => send(ctx, { address: batcherAddress, abi: batcherAbi, functionName: "dispatchBatch", args: [] }),
    [send, batcherAddress],
  );

  const callback = useCallback(
    async (ctx: ActionContext, batch: BatchInfo) => {
      const { cleartext, proof } = await decryptAggregate(ctx, batch.unwrapRequestId);
      await send(ctx, { address: batcherAddress, abi: batcherAbi, functionName: "dispatchBatchCallback", args: [batch.id, cleartext, proof] });
      return cleartext;
    },
    [send, decryptAggregate, batcherAddress],
  );

  /** BatchRequestManager.notifyDeposit/notifyRedeem for the batcher: open to anyone, pays Centrifuge's message gas */
  const notify = useCallback(
    async (ctx: ActionContext) => {
      if (!account) throw new Error("Connect your wallet first.");
      const key = investorKey(cfg.batcher);
      const brm = { address: pool.batchRequestManager, abi: batchRequestManagerAbi } as const;
      const args = [pool.poolId, pool.shareClassId, key, pool.assetId] as const;
      if (cfg.side === "deposit") {
        const maxClaims = await readContract(wagmiConfig, { ...brm, functionName: "maxDepositClaims", args });
        return send(ctx, {
          ...brm,
          functionName: "notifyDeposit",
          args: [pool.poolId, pool.shareClassId, pool.assetId, BigInt(key), maxClaims, account],
          value: CENTRIFUGE_GAS_VALUE,
        });
      }
      const maxClaims = await readContract(wagmiConfig, { ...brm, functionName: "maxRedeemClaims", args });
      return send(ctx, {
        ...brm,
        functionName: "notifyRedeem",
        args: [pool.poolId, pool.shareClassId, pool.assetId, BigInt(key), maxClaims, account],
        value: CENTRIFUGE_GAS_VALUE,
      });
    },
    [account, cfg.batcher, cfg.side, send],
  );

  const claim = useCallback(
    (ctx: ActionContext, batchId: bigint) => {
      if (!account) throw new Error("Connect your wallet first.");
      return send(ctx, { address: batcherAddress, abi: batcherAbi, functionName: "claim", args: [batchId, account] });
    },
    [send, account, batcherAddress],
  );

  const quit = useCallback(
    (ctx: ActionContext, batchId: bigint) => send(ctx, { address: batcherAddress, abi: batcherAbi, functionName: "quit", args: [batchId] }),
    [send, batcherAddress],
  );

  /** VaultBatcher.cancelRequest: the owner at any time, anyone from the batch's `cancelableAt` */
  const cancel = useCallback(
    (ctx: ActionContext, batchId: bigint) =>
      send(ctx, { address: batcherAddress, abi: batcherAbi, functionName: "cancelRequest", args: [batchId] }),
    [send, batcherAddress],
  );

  return { dispatch, callback, notify, claim, quit, cancel, decryptAggregate };
}
