import { usePendingUnshield, useResumeUnshield, useUnshield } from "@zama-fhe/react-sdk";
import { UnshieldAlreadyFinalizedError } from "@zama-fhe/sdk";
import { zeroAddress } from "viem";

import { confidentialVault } from "../config/deployment";
import { useAction, type ActionContext } from "../hooks/useAction";
import { useGate } from "../hooks/useGate";
import { formatAmount } from "../lib/format";
import { ActionButton, ActionError } from "./ui";

/**
 * Unwraps the whole cUSDC balance into public USDC, or finishes an unwrap interrupted between its two
 * transactions. Renders nothing when there is neither.
 */
export function UnwrapButton({ balance }: { balance: bigint | undefined }) {
  const gate = useGate();
  const action = useAction();
  const cUSDC = confidentialVault?.cUSDC ?? zeroAddress;
  const unshield = useUnshield(cUSDC);
  const resume = useResumeUnshield(cUSDC);
  const pending = usePendingUnshield(cUSDC, { enabled: gate === "ready" && !!confidentialVault });

  const interrupted = pending.data;
  const hasBalance = balance !== undefined && balance > 0n;
  // Stays up while running or failed: the balance drops to zero as soon as the cUSDC is burnt
  if (gate !== "ready" || (!interrupted && !hasBalance && !action.pending && !action.error)) return null;

  const run = async (ctx: ActionContext) => {
    const callbacks = {
      onFinalizing: () => ctx.step("Decrypting…"),
      onFinalizeSubmitted: (hash: `0x${string}`) => {
        ctx.tx(hash);
        ctx.step("Releasing USDC…");
      },
    };
    try {
      if (interrupted) {
        ctx.step("Finishing…");
        await resume.mutateAsync({ unwrapTxHash: interrupted });
      } else {
        ctx.step("Encrypting…");
        await unshield.mutateAsync({
          amount: balance!,
          ...callbacks,
          onUnwrapSubmitted: (hash) => {
            ctx.tx(hash);
            ctx.step("Burning cUSDC…");
          },
        });
      }
    } catch (error) {
      if (!(error instanceof UnshieldAlreadyFinalizedError)) throw error;
    }
  };

  return (
    <>
      <ActionButton
        small
        variant="secondary"
        className="stat-action"
        action={action}
        disabled={!interrupted && !hasBalance}
        title="The amount you unwrap becomes public. Takes two transactions."
        onRun={() =>
          action.run(run, {
            success: interrupted ? "Unwrap completed" : `Unwrapped ${formatAmount(balance!)} cUSDC to USDC`,
            successBody: "The amount is now public.",
          })
        }
      >
        {interrupted ? "Resume unwrap" : "Unwrap to USDC"}
      </ActionButton>
      <ActionError action={action} />
    </>
  );
}
