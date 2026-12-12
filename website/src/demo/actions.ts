import { useConfidentialTransferAndCall, useResumeUnshield, useShield, useUnshield } from "@zama-fhe/react-sdk";
import { UnshieldAlreadyFinalizedError } from "@zama-fhe/sdk";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { BaseError, ContractFunctionRevertedError, decodeEventLog, type Hex } from "viem";

import { batcherAbi, usdcAbi } from "../abi/generated";
import { confidentialVault, pool, sideConfig, type Side } from "../config/deployment";
import type { ActionContext } from "../hooks/useAction";
import { useBatchActions } from "../hooks/useBatchActions";
import { useContractTx } from "../hooks/useContractTx";
import { usePrivacyKey } from "../hooks/usePrivacyKey";
import { pokeKeeper } from "../keeper/browser";
import { demoPublicClient } from "./clients";
import { FUND_FLOOR } from "./config";
import { fundAccount, quoteFunding, sweepBack } from "./funding";
import type { DemoAction } from "./machine";
import { getSession, recordTx, updateSession } from "./session";

/** Reverts that mean "someone already took this step" or "not yet": a nudge that hits one simply re-reads */
const ALREADY = new Set([
  "BatchUnexpectedState",
  "BatchInFlight",
  "BatchTooYoung",
  "EmptyBatch",
  "RequestNotSettled",
  "NoOrderFound",
]);

export function revertName(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; current && depth < 8; depth++) {
    if (current instanceof BaseError) {
      const revert = current.walk((e) => e instanceof ContractFunctionRevertedError);
      if (revert instanceof ContractFunctionRevertedError) return revert.data?.errorName;
      return undefined;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

export class DemoBlockedError extends Error {}

/** The batch a join landed in, from the batcher's `Joined` event in the join's receipt */
function joinedBatch(logs: readonly { address?: Hex; topics: readonly Hex[]; data: Hex }[], batcher: Hex, account: Hex) {
  for (const log of logs) {
    if (log.address && log.address.toLowerCase() !== batcher.toLowerCase()) continue;
    try {
      const event = decodeEventLog({ abi: batcherAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      const args = event.args as { batchId?: bigint; account?: Hex };
      if (event.eventName === "Joined" && args.account?.toLowerCase() === account.toLowerCase()) return args.batchId;
    } catch {
      // another contract's event
    }
  }
  return undefined;
}

/**
 * The demo's steps, on top of the app's own hooks: they act for wagmi's current account, which the runner has
 * checked is the demo account. Every transaction the demo account sends is filed under its step.
 */
export function useDemoActions() {
  const vault = confidentialVault!;
  const send = useContractTx();
  const key = usePrivacyKey();
  const queryClient = useQueryClient();
  const shield = useShield({ address: vault.cUSDC });
  const joinDeposit = useConfidentialTransferAndCall({ address: vault.cUSDC });
  const joinRedeem = useConfidentialTransferAndCall({ address: vault.cShare });
  const unshield = useUnshield(vault.cUSDC);
  const resume = useResumeUnshield(vault.cUSDC);
  const depositBatch = useBatchActions(sideConfig(vault, "deposit"));
  const redeemBatch = useBatchActions(sideConfig(vault, "redeem"));
  const batch: Record<Side, ReturnType<typeof useBatchActions>> = useMemo(
    () => ({ deposit: depositBatch, redeem: redeemBatch }),
    [depositBatch, redeemBatch],
  );

  return useCallback(
    async (action: DemoAction, ctx: ActionContext): Promise<void> => {
      const session = getSession();
      if (!session) throw new DemoBlockedError("The demo ended.");
      const address = session.address;

      switch (action.kind) {
        case "fund": {
          // A funding sent before a reload may have landed already
          if (session.fundTx) {
            const receipt = await demoPublicClient
              .waitForTransactionReceipt({ hash: session.fundTx, timeout: 60_000 })
              .catch(() => undefined);
            if (receipt?.status === "success") return updateSession((s) => ({ ...s, funded: true }));
          }
          const balance = await demoPublicClient.getBalance({ address });
          if (balance >= FUND_FLOOR / 2n) return updateSession((s) => ({ ...s, funded: true }));
          const quote = await quoteFunding();
          if (!quote.ok) throw new DemoBlockedError(quote.reason);
          ctx.step("Sending test ETH from the demo faucet…");
          await fundAccount(address, quote.amount, (hash) => {
            updateSession((s) => ({ ...s, fundTx: hash }));
            recordTx("setup.fund", hash);
            ctx.tx(hash);
          });
          updateSession((s) => ({ ...s, funded: true }));
          await queryClient.invalidateQueries();
          return;
        }
        case "grantKey":
          ctx.step("Signing the privacy key (no gas)…");
          await key.grant();
          return;
        case "mint":
          ctx.step("Minting test USDC…");
          await send(ctx, { address: pool.usdc, abi: usdcAbi, functionName: "mint", args: [address, BigInt(session.amount)] });
          updateSession((s) => ({ ...s, mintedAt: Date.now() }));
          return;
        case "shield":
          ctx.step("Approving USDC…");
          await shield.mutateAsync({
            amount: action.amount,
            onApprovalSubmitted: (hash) => {
              ctx.tx(hash);
              ctx.step("Approving USDC…");
            },
            onShieldSubmitted: (hash) => {
              ctx.tx(hash);
              ctx.step("Shielding into cUSDC…");
            },
          });
          updateSession((s) => ({ ...s, shieldedAt: Date.now() }));
          await queryClient.invalidateQueries();
          return;
        case "join": {
          const cfg = sideConfig(vault, action.side);
          const token = action.side === "deposit" ? joinDeposit : joinRedeem;
          ctx.step("Encrypting the amount in your browser…");
          const result = await token.mutateAsync({
            to: cfg.batcher,
            amount: action.amount,
            data: "0x",
            onEncryptComplete: () => ctx.step("Sending the encrypted amount…"),
            onTransferSubmitted: (hash) => {
              ctx.tx(hash);
              ctx.step("Joining the batch…");
            },
          });
          const batchId = joinedBatch(result.receipt.logs, cfg.batcher, address);
          if (batchId === undefined) throw new Error("The join was mined, but the batcher reported no Joined event for this account.");
          const receipt = await demoPublicClient.getTransactionReceipt({ hash: result.txHash });
          updateSession((s) => ({
            ...s,
            sides: {
              ...s.sides,
              [action.side]: {
                batchId: batchId.toString(),
                joinBlock: receipt.blockNumber.toString(),
                joined: action.amount.toString(),
                joinTx: result.txHash,
              },
            },
          }));
          // The keeper may idle on a long backoff: have it look at the batch now
          pokeKeeper();
          await queryClient.invalidateQueries();
          return;
        }
        case "nudge": {
          const actions = batch[action.side];
          try {
            if (action.what === "dispatch") await actions.dispatch(ctx);
            else if (action.what === "notify") await actions.notify(ctx);
            else await actions.callback(ctx, action.batch);
          } catch (error) {
            const name = revertName(error);
            if (name && ALREADY.has(name)) return; // someone else took the step first
            throw error;
          }
          pokeKeeper();
          return;
        }
        case "claim": {
          const receipt = await batch[action.side].claim(ctx, action.batchId);
          updateSession((s) => {
            const side = s.sides[action.side];
            return side ? { ...s, sides: { ...s.sides, [action.side]: { ...side, claimTx: receipt.transactionHash } } } : s;
          });
          return;
        }
        case "quit": {
          const receipt = await batch[action.side].quit(ctx, action.batchId);
          updateSession((s) => {
            const side = s.sides[action.side];
            return side ? { ...s, sides: { ...s.sides, [action.side]: { ...side, quitTx: receipt.transactionHash } } } : s;
          });
          return;
        }
        case "rejoin":
          updateSession((s) => {
            const sides = { ...s.sides };
            delete sides[action.side];
            return { ...s, sides };
          });
          return;
        case "unshield":
          try {
            await unshield.mutateAsync({
              amount: action.amount,
              onUnwrapSubmitted: (hash) => {
                ctx.tx(hash);
                ctx.step("Burning cUSDC…");
              },
              onFinalizing: () => ctx.step("Waiting for the Zama network to decrypt the amount…"),
              onFinalizeSubmitted: (hash) => {
                ctx.tx(hash);
                ctx.step("Releasing USDC…");
              },
            });
          } catch (error) {
            if (!(error instanceof UnshieldAlreadyFinalizedError)) throw error;
          }
          updateSession((s) => ({ ...s, unshielded: true }));
          await queryClient.invalidateQueries();
          return;
        case "resumeUnshield":
          try {
            await resume.mutateAsync({
              unwrapTxHash: action.unwrapTxHash,
              onFinalizing: () => ctx.step("Waiting for the Zama network to decrypt the amount…"),
              onFinalizeSubmitted: (hash) => {
                ctx.tx(hash);
                ctx.step("Releasing USDC…");
              },
            });
          } catch (error) {
            if (!(error instanceof UnshieldAlreadyFinalizedError)) throw error;
          }
          updateSession((s) => ({ ...s, unshielded: true }));
          await queryClient.invalidateQueries();
          return;
        case "sweep": {
          ctx.step("Returning the leftover test ETH…");
          const hash = await sweepBack(session.key, (h) => {
            recordTx("finish.sweep", h);
            ctx.tx(h);
          });
          updateSession((s) => ({ ...s, sweepTx: hash, swept: true, status: "done", doneAt: Date.now() }));
          return;
        }
      }
    },
    [vault, send, key, queryClient, shield, joinDeposit, joinRedeem, unshield, resume, batch],
  );
}
