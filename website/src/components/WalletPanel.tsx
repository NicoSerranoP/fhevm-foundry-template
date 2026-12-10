import { usePendingUnshield, useResumeUnshield, useShield, useUnshield } from "@zama-fhe/react-sdk";
import { UnshieldAlreadyFinalizedError } from "@zama-fhe/sdk";
import { useState } from "react";
import { useAccount } from "wagmi";

import { mockUsdcAbi } from "../abi/generated";
import { pool, SYMBOLS, type ConfidentialVault } from "../config/deployment";
import { useAction } from "../hooks/useAction";
import { useGate } from "../hooks/useGate";
import type { ConfidentialBalances } from "../hooks/useBalances";
import { useContractTx } from "../hooks/useContractTx";
import type { usePool } from "../hooks/usePool";
import { formatAmount, parseAmount, toInputValue } from "../lib/format";
import { ActionButton, ActionError, AmountInput, Notice } from "./ui";
import { GateButton } from "./Wallet";

const FAUCET_AMOUNT = 1_000_000_000n;

/** Moving between public USDC and confidential cUSDC: both directions are public, by design of wrapping */
export function WalletPanel({
  vault,
  balances,
  pool: poolState,
}: {
  vault: ConfidentialVault;
  balances: ConfidentialBalances;
  pool: ReturnType<typeof usePool>;
}) {
  const { address } = useAccount();
  const gate = useGate();
  const send = useContractTx();

  const [shieldInput, setShieldInput] = useState("");
  const [unshieldInput, setUnshieldInput] = useState("");
  const faucetAction = useAction();
  const shieldAction = useAction();
  const unshieldAction = useAction();
  const resumeAction = useAction();

  const shield = useShield({ address: vault.cUSDC });
  const unshield = useUnshield(vault.cUSDC);
  const pending = usePendingUnshield(vault.cUSDC, { enabled: gate === "ready" });
  const resume = useResumeUnshield(vault.cUSDC);

  const shieldAmount = parseAmount(shieldInput);
  const unshieldAmount = parseAmount(unshieldInput);
  const publicUsdc = poolState.usdcBalance ?? 0n;
  const cUSDC = balances.cUSDC.value;
  const shieldTooMuch = shieldAmount !== undefined && shieldAmount > publicUsdc;
  const unshieldTooMuch = unshieldAmount !== undefined && cUSDC !== undefined && unshieldAmount > cUSDC;

  if (gate !== "ready") return <GateButton step={gate} />;

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="panel stack-sm">
        <div className="row-between">
          <div>
            <strong className="small">Test USDC</strong>
            <p className="hint">The pool's USDC is a Sepolia stand-in anyone can mint.</p>
          </div>
          <ActionButton
            small
            variant="secondary"
            action={faucetAction}
            onRun={() =>
              faucetAction.run(
                (ctx) =>
                  send(ctx, { address: pool.usdc, abi: mockUsdcAbi, functionName: "faucet", args: [address!, FAUCET_AMOUNT] }),
                { success: "Minted 1,000 test USDC" },
              )
            }
          >
            Mint 1,000
          </ActionButton>
        </div>
        <ActionError action={faucetAction} />
      </div>

      <div className="stack-sm">
        <AmountInput
          id="shield-amount"
          label="Shield USDC → cUSDC"
          unit="USDC"
          value={shieldInput}
          onChange={(v) => {
            setShieldInput(v);
            shieldAction.reset();
          }}
          invalid={shieldTooMuch}
          onMax={publicUsdc > 0n ? () => setShieldInput(toInputValue(publicUsdc)) : undefined}
          available={`${formatAmount(publicUsdc)} USDC public`}
        />
        <ActionButton
          block
          action={shieldAction}
          disabled={shieldAmount === undefined || shieldTooMuch}
          onRun={() =>
            shieldAction.run(
              async (ctx) => {
                ctx.step("Confirm the approval…");
                const result = await shield.mutateAsync({
                  amount: shieldAmount!,
                  onApprovalSubmitted: () => ctx.step("Approving USDC…"),
                  onShieldSubmitted: (hash) => {
                    ctx.tx(hash);
                    ctx.step("Shielding…");
                  },
                });
                setShieldInput("");
                return result;
              },
              { success: `Shielded ${formatAmount(shieldAmount!)} USDC`, successBody: "Your cUSDC balance is encrypted." },
            )
          }
        >
          {shieldTooMuch ? "Not enough USDC" : "Shield"}
        </ActionButton>
        <ActionError action={shieldAction} />
      </div>

      <div className="divider" style={{ margin: 0 }} />

      <div className="stack-sm">
        {pending.data && (
          <Notice kind="warn">
            <div className="stack-sm">
              <span>An unshield was interrupted before its USDC was released.</span>
              <ActionButton
                small
                variant="secondary"
                action={resumeAction}
                onRun={() =>
                  resumeAction.run(
                    async (ctx) => {
                      ctx.step("Finishing the unshield…");
                      try {
                        return await resume.mutateAsync({ unwrapTxHash: pending.data! });
                      } catch (error) {
                        if (error instanceof UnshieldAlreadyFinalizedError) return undefined;
                        throw error;
                      }
                    },
                    { success: "Unshield completed" },
                  )
                }
              >
                Resume unshield
              </ActionButton>
              <ActionError action={resumeAction} />
            </div>
          </Notice>
        )}
        <AmountInput
          id="unshield-amount"
          label="Unshield cUSDC → USDC"
          unit={SYMBOLS.cUSDC}
          value={unshieldInput}
          onChange={(v) => {
            setUnshieldInput(v);
            unshieldAction.reset();
          }}
          invalid={unshieldTooMuch}
          onMax={cUSDC !== undefined && cUSDC > 0n ? () => setUnshieldInput(toInputValue(cUSDC)) : undefined}
          available={cUSDC !== undefined ? `${formatAmount(cUSDC)} cUSDC` : undefined}
        />
        <ActionButton
          block
          variant="secondary"
          action={unshieldAction}
          disabled={unshieldAmount === undefined || unshieldTooMuch}
          onRun={() =>
            unshieldAction.run(
              async (ctx) => {
                ctx.step("Encrypting the amount…");
                try {
                  const result = await unshield.mutateAsync({
                    amount: unshieldAmount!,
                    onUnwrapSubmitted: (hash) => {
                      ctx.tx(hash);
                      ctx.step("Burning cUSDC…");
                    },
                    onFinalizing: () => ctx.step("Waiting for the Zama network to decrypt…"),
                    onFinalizeSubmitted: (hash) => {
                      ctx.tx(hash);
                      ctx.step("Releasing USDC…");
                    },
                  });
                  setUnshieldInput("");
                  return result;
                } catch (error) {
                  if (error instanceof UnshieldAlreadyFinalizedError) return undefined;
                  throw error;
                }
              },
              { success: `Unshielded ${formatAmount(unshieldAmount!)} cUSDC`, successBody: "The USDC is back in your public wallet." },
            )
          }
        >
          {unshieldTooMuch ? "Not enough cUSDC" : "Unshield"}
        </ActionButton>
        <p className="hint">
          Unshielding makes the amount public: the Zama network decrypts it so the wrapper can release your USDC. It
          takes two transactions.
        </p>
        <ActionError action={unshieldAction} />
      </div>
    </div>
  );
}
