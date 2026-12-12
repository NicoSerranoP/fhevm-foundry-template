import { useConfidentialTransferAndCall, useShield } from "@zama-fhe/react-sdk";
import { useState } from "react";
import { useAccount } from "wagmi";

import { usdcAbi } from "../abi/generated";
import { confidentialVault, pool, SYMBOLS, type SideConfig } from "../config/deployment";
import { useAction } from "../hooks/useAction";
import { useGate } from "../hooks/useGate";
import type { ConfidentialBalances } from "../hooks/useBalances";
import type { BatcherState } from "../hooks/useBatcher";
import { useContractTx } from "../hooks/useContractTx";
import { useNow } from "../hooks/useNow";
import { useParticipants } from "../hooks/useParticipants";
import type { usePool } from "../hooks/usePool";
import { pokeKeeper } from "../keeper/browser";
import { formatAmount, formatDuration, formatUsd, parseAmount, shareValue, toInputValue } from "../lib/format";
import { ActionButton, ActionError, AmountInput, ClockIcon, Notice, UsersIcon } from "./ui";
import { GateButton } from "./Wallet";

const FAUCET_AMOUNT = 1_000_000_000n; // 1,000 USDC

interface JoinPanelProps {
  cfg: SideConfig;
  batcher: BatcherState;
  balances: ConfidentialBalances;
  pool: ReturnType<typeof usePool>;
}

/**
 * Deposit (cUSDC -> pool shares) or redeem (cShare -> USDC): the user's amount is encrypted in the browser and
 * joins the open batch through `confidentialTransferAndCall`, so nobody on chain sees it. A deposit larger
 * than the confidential balance shields the difference first, as its own step.
 */
export function JoinPanel({ cfg, batcher, balances, pool: poolState }: JoinPanelProps) {
  const isDeposit = cfg.side === "deposit";
  const { address } = useAccount();
  const gate = useGate();
  const now = useNow();
  const [input, setInput] = useState("");

  const shieldAction = useAction();
  const joinAction = useAction();
  const faucetAction = useAction();
  const send = useContractTx();

  const transferAndCall = useConfidentialTransferAndCall({ address: cfg.fromToken });
  const shield = useShield({ address: confidentialVault!.cUSDC });

  const amount = parseAmount(input);
  const invalid = input !== "" && amount === undefined;
  const confidential = isDeposit ? balances.cUSDC.value : balances.cShare.value;
  const publicUsdc = poolState.usdcBalance ?? 0n;

  const shortfall = isDeposit && amount !== undefined && confidential !== undefined && amount > confidential
    ? amount - confidential
    : 0n;
  const canShield = shortfall > 0n && shortfall <= publicUsdc;
  const tooMuch = amount !== undefined && confidential !== undefined && (isDeposit ? shortfall > publicUsdc : amount > confidential);

  const batchId = batcher.currentBatchId;
  const openedAt = batcher.readyAt !== undefined && batcher.minBatchAge !== undefined
    ? batcher.readyAt - Number(batcher.minBatchAge)
    : undefined;
  const participants = useParticipants(cfg.batcher, batchId, openedAt);
  const closesIn = batcher.readyAt !== undefined ? batcher.readyAt - now : undefined;

  const runShield = () =>
    shieldAction.run(
      async (ctx) => {
        ctx.step("Confirm the approval…");
        return shield.mutateAsync({
          amount: shortfall,
          onApprovalSubmitted: () => ctx.step("Approving USDC…"),
          onShieldSubmitted: (hash) => {
            ctx.tx(hash);
            ctx.step("Shielding…");
          },
        });
      },
      { success: `Moved ${formatAmount(shortfall)} USDC into your private balance`, successBody: "It is encrypted and ready to deposit." },
    );

  const runJoin = () =>
    joinAction.run(
      async (ctx) => {
        ctx.step("Checking your balance and encrypting the amount…");
        const result = await transferAndCall.mutateAsync({
          to: cfg.batcher,
          amount: amount!,
          data: "0x",
          onEncryptComplete: () => ctx.step("Confirm in your wallet…"),
          onTransferSubmitted: (hash) => {
            ctx.tx(hash);
            ctx.step("Joining the batch…");
          },
        });
        setInput("");
        // The keeper may be idling on a long backoff: have it look at the batch now
        pokeKeeper();
        return result;
      },
      {
        success: `${isDeposit ? "Deposit" : "Withdrawal"} joined batch #${batchId}`,
        successBody: "Your amount stays encrypted. When the batch is sent to the pool, its combined total is revealed.",
      },
    );

  const runFaucet = () =>
    faucetAction.run(
      (ctx) =>
        send(ctx, { address: pool.usdc, abi: usdcAbi, functionName: "mint", args: [address!, FAUCET_AMOUNT] }),
      { success: "Minted 1,000 test USDC" },
    );

  const maxValue = confidential === undefined ? undefined : isDeposit ? confidential + publicUsdc : confidential;
  const balanceFailed = isDeposit ? balances.cUSDC.failed : balances.cShare.failed;
  const estimate = !isDeposit && amount !== undefined && poolState.pricePerShare !== undefined
    ? shareValue(amount, poolState.pricePerShare)
    : undefined;

  // A running action keeps the button until it ends: balances refetch mid-transaction, and the button must not
  // switch to another state (and lose its progress) while the user waits for confirmation
  const running = [shieldAction, joinAction, faucetAction].find((a) => a.pending);

  let primary;
  if (running) primary = <ActionButton block action={running} onRun={() => {}}>{null}</ActionButton>;
  else if (gate !== "ready") primary = <GateButton step={gate} />;
  else if (amount === undefined)
    primary = <button className="btn btn-primary btn-block" disabled>{invalid ? "Enter a valid amount" : "Enter an amount"}</button>;
  else if (confidential === undefined)
    // Never offer a shield or a join against a balance not decrypted yet
    primary = (
      <button className="btn btn-primary btn-block" disabled>
        {balanceFailed ? "Your private balance is not available yet" : "Loading your private balance…"}
      </button>
    );
  else if (tooMuch)
    primary = isDeposit ? (
      <ActionButton block action={faucetAction} onRun={runFaucet} variant="secondary">
        Not enough USDC · Mint 1,000 test USDC
      </ActionButton>
    ) : (
      <button className="btn btn-primary btn-block" disabled>Not enough pool shares</button>
    );
  else if (canShield)
    primary = (
      <ActionButton block action={shieldAction} onRun={runShield}>
        Step 1 of 2 · Move {formatAmount(shortfall)} USDC into private balance
      </ActionButton>
    );
  else
    primary = (
      <ActionButton block action={joinAction} onRun={runJoin}>
        {isDeposit ? "Deposit privately" : "Withdraw privately"}
      </ActionButton>
    );

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="panel row-between small">
        <span className="row" style={{ gap: 6 }}>
          <ClockIcon />
          {batchId !== undefined ? (
            <span>
              Batch <strong>#{batchId.toString()}</strong>{" "}
              {closesIn === undefined
                ? ""
                : closesIn > 0
                  ? `· gathers ${isDeposit ? "deposits" : "withdrawals"} for ${formatDuration(closesIn)}`
                  : batcher.openEmpty
                    ? "· waiting for its first participant"
                    : "· ready to dispatch"}
            </span>
          ) : (
            <span className="faint">Loading batch…</span>
          )}
        </span>
        <span className="row faint" style={{ gap: 5 }} title="Accounts in this batch (who joins is public, amounts are not)">
          <UsersIcon /> {participants.data ?? "–"}
        </span>
      </div>

      <AmountInput
        id={`${cfg.side}-amount`}
        label={isDeposit ? "Amount to deposit" : "Shares to withdraw"}
        unit={isDeposit ? "USDC" : SYMBOLS.cShare}
        value={input}
        onChange={(v) => {
          setInput(v);
          joinAction.reset();
          shieldAction.reset();
        }}
        invalid={invalid || tooMuch}
        disabled={gate !== "ready"}
        onMax={maxValue !== undefined && maxValue > 0n ? () => setInput(toInputValue(maxValue)) : undefined}
        available={
          gate === "ready" && confidential !== undefined
            ? isDeposit
            ? `${formatAmount(confidential)} private + ${formatAmount(publicUsdc)} in wallet`
            : `${formatAmount(confidential)} shares available`
            : undefined
        }
      />

      {amount !== undefined && !tooMuch && gate === "ready" && (
        <ol className="plan" aria-label="What happens">
          {shortfall > 0n && (
            <li>
              <span className="plan-index">1</span>
              <span>Move {formatAmount(shortfall)} USDC into your private vault balance</span>
              <span className="tag tag-public">Public</span>
            </li>
          )}
          <li>
            <span className="plan-index">{shortfall > 0n ? 2 : 1}</span>
            <span>
              Add {formatAmount(amount)} {isDeposit ? "USDC" : "shares"} to shared batch #{batchId?.toString()}
            </span>
            <span className="tag tag-private">Encrypted</span>
          </li>
          <li>
            <span className="plan-index">{shortfall > 0n ? 3 : 2}</span>
            <span>
              {isDeposit
                ? "Claim pool shares once the manager approves the batch"
                : "Claim USDC, yield included, once the manager processes the batch"}
            </span>
            <span className="tag tag-private">Encrypted</span>
          </li>
        </ol>
      )}

      {estimate !== undefined && (
        <p className="hint">
          ≈ {formatUsd(estimate)} at today's share price. The final amount uses the price on the day the pool
          manager processes the batch.
        </p>
      )}

      {gate === "ready" && balanceFailed && (
        <Notice kind="warn">
          Your encrypted balance could not be decrypted yet. The app retries on its own; if it persists, reload the
          page.
        </Notice>
      )}
      {gate === "ready" && participants.data === 0 && (
        <Notice kind="warn">
          You would be the first in this batch. If nobody else joins before it is dispatched, the batch total
          reveals your amount.
        </Notice>
      )}
      {shortfall > 0n && canShield && (
        <Notice kind="info">
          The amount you move from your public wallet is visible. Moving funds into the private balance before you
          deposit can make the two transactions harder to link.
        </Notice>
      )}

      {primary}
      <ActionError action={shieldAction} />
      <ActionError action={joinAction} />
      <ActionError action={faucetAction} />
    </div>
  );
}
