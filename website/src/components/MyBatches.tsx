import { useDecryptValues } from "@zama-fhe/react-sdk";
import { useMemo } from "react";
import type { Hex } from "viem";

import type { SideConfig } from "../config/deployment";
import { useAction } from "../hooks/useAction";
import { useBatchActions } from "../hooks/useBatchActions";
import type { BatcherState } from "../hooks/useBatcher";
import { useNow } from "../hooks/useNow";
import { usePrivacyKey } from "../hooks/usePrivacyKey";
import { BatchState, claimAmount, isRefundOnly, refundAmount, stageOf, wasTooSmall, type BatchInfo } from "../lib/batch";
import { formatAmount, formatDuration, isInitialized } from "../lib/format";
import { EncryptedValue } from "./EncryptedValue";
import { ActionButton, ActionError } from "./ui";

interface Row {
  batcher: BatcherState;
  batch: BatchInfo;
}

function statusText(row: Row, amount: bigint | undefined, now: number): { label: string; tone: string } {
  const { batch, batcher } = row;
  if (batch.state === BatchState.Pending) {
    const left = batcher.readyAt !== undefined ? batcher.readyAt - now : 0;
    return { label: left > 0 ? `Open · closes in ${formatDuration(left)}` : "Open · ready to dispatch", tone: "tag-public" };
  }
  if (batch.state === BatchState.Dispatched) {
    const stage = stageOf(batch, { now, vault: batcher.position });
    if ((stage.kind === "awaitingManager" || stage.kind === "awaitingNotify") && stage.cancelling)
      return { label: "Cancelling · awaiting the vault", tone: "tag-warn" };
    if (stage.kind === "settleable") {
      const settle = { fulfilled: "Fulfilled", cancelled: "Cancelled by the vault", split: "Partly fulfilled" };
      return { label: `${settle[stage.outcome]} · ready to settle`, tone: "tag-accent" };
    }
    const labels: Record<string, string> = {
      decrypting: "Dispatched · decrypting total",
      awaitingManager: "At the vault · awaiting the pool manager",
      awaitingNotify: "Approved · being delivered",
    };
    return { label: labels[stage.kind] ?? "At the vault", tone: "tag-accent" };
  }
  if (isRefundOnly(batch))
    return batch.refunded
      ? { label: "Refunded", tone: "tag-public" }
      : { label: "Filled too little to distribute · refund ready", tone: "tag-warn" };
  if (batch.state === BatchState.Finalized)
    return amount === 0n ? { label: "Claimed", tone: "tag-ok" } : { label: "Settled · ready to claim", tone: "tag-ok" };
  if (amount === 0n) return { label: "Refunded", tone: "tag-public" };
  if (wasTooSmall(batch)) {
    const min = batcher.minAssets !== undefined ? ` ${formatAmount(batcher.minAssets)} USDC` : "";
    return { label: `Never reached the vault (under${min} minimum, or cancelled) · refund ready`, tone: "tag-warn" };
  }
  return { label: "Cancelled · refund ready", tone: "tag-warn" };
}

function BatchRow({ row, amount, locked, loading }: { row: Row; amount: bigint | undefined; locked: boolean; loading: boolean }) {
  const cfg: SideConfig = row.batcher.cfg;
  const { batch } = row;
  const now = useNow(5000);
  const actions = useBatchActions(cfg);
  const action = useAction();
  const status = statusText(row, amount, now);

  const refundOnly = isRefundOnly(batch);
  const canClaim =
    batch.state === BatchState.Finalized && amount !== undefined && amount > 0n && !(refundOnly && batch.refunded);
  const canQuit = (batch.state === BatchState.Pending || batch.state === BatchState.Canceled) && amount !== undefined && amount > 0n;
  const output = canClaim && !refundOnly ? claimAmount(amount, batch.exchangeRate) : undefined;
  // A partly cancelled batch also refunds the unfilled share of the deposit, once per claim
  const refund = canClaim && batch.refundRate > 0n ? refundAmount(amount, batch.refundRate) : undefined;

  return (
    <tr>
      <td>
        <strong>#{batch.id.toString()}</strong>{" "}
        <span className="faint small">{cfg.title.toLowerCase()}</span>
      </td>
      <td>
        <EncryptedValue value={amount} locked={locked} loading={loading} symbol={cfg.fromSymbol} />
      </td>
      <td>
        <span className={`tag ${status.tone}`}>{status.label}</span>
        {output !== undefined && (
          <div className="hint">
            ≈ {formatAmount(output)} {cfg.toSymbol}
            {refund !== undefined && ` + ${formatAmount(refund)} ${cfg.fromSymbol} back`}
          </div>
        )}
        {output === undefined && refund !== undefined && (
          <div className="hint">
            ≈ {formatAmount(refund)} {cfg.fromSymbol} back
          </div>
        )}
        <ActionError action={action} />
      </td>
      <td>
        {canClaim && (
          <ActionButton
            small
            action={action}
            onRun={() =>
              action.run((ctx) => actions.claim(ctx, batch.id), {
                success: `Claimed batch #${batch.id}`,
                successBody: refundOnly
                  ? `Your ${cfg.fromSymbol} refund arrived encrypted.`
                  : refund !== undefined
                    ? `Your ${cfg.toSymbol} and the unfilled ${cfg.fromSymbol} arrived encrypted.`
                    : `Your ${cfg.toSymbol} arrived encrypted.`,
              })
            }
          >
            {refundOnly ? "Claim refund" : "Claim"}
          </ActionButton>
        )}
        {canQuit && (
          <ActionButton
            small
            variant="secondary"
            action={action}
            onRun={() =>
              action.run((ctx) => actions.quit(ctx, batch.id), {
                success: batch.state === BatchState.Canceled ? "Refund withdrawn" : `Left batch #${batch.id}`,
                successBody: `Your ${cfg.fromSymbol} is back, still encrypted.`,
              })
            }
          >
            {batch.state === BatchState.Canceled ? "Withdraw refund" : "Leave batch"}
          </ActionButton>
        )}
      </td>
    </tr>
  );
}

/** The batches the user joined, newest first, with their own encrypted amounts decrypted for them only */
export function MyBatches({ deposit, redeem }: { deposit: BatcherState; redeem: BatcherState }) {
  const key = usePrivacyKey();

  const rows: Row[] = useMemo(
    () =>
      [deposit, redeem]
        .flatMap((batcher) =>
          batcher.batches.filter((b) => isInitialized(b.deposit)).map((batch) => ({ batcher, batch })),
        )
        .sort((a, b) => Number(b.batch.id - a.batch.id)),
    [deposit, redeem],
  );

  const inputs = useMemo(
    () => rows.map((r) => ({ encryptedValue: r.batch.deposit as Hex, contractAddress: r.batcher.cfg.batcher })),
    [rows],
  );
  const decrypted = useDecryptValues(inputs, { enabled: key.ready && inputs.length > 0 });

  const amountOf = (row: Row): bigint | undefined => {
    const handle = row.batch.deposit?.toLowerCase();
    const entry = Object.entries(decrypted.data ?? {}).find(([k]) => k.toLowerCase() === handle);
    return entry ? BigInt(entry[1] as bigint) : undefined;
  };

  const claimable = rows.filter(
    (r) => r.batch.state === BatchState.Finalized && (amountOf(r) ?? 0n) > 0n && !(isRefundOnly(r.batch) && r.batch.refunded),
  ).length;

  return (
    <section className="card" aria-label="Your batches" data-demo-anchor="my-batches">
      <div className="card-head">
        <div>
          <h3 className="card-title">Your batches</h3>
          <p>Your amount is encrypted in the shared record. Only you can view it after setting up private balance access.</p>
        </div>
        {claimable > 0 && <span className="tag tag-ok">{claimable} to claim</span>}
      </div>
      {rows.length === 0 ? (
        <div className="empty">Your deposits and withdrawals will appear here once you join a batch.</div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Batch</th>
                <th>Your amount</th>
                <th>Status</th>
                <th>
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <BatchRow
                  key={`${row.batcher.cfg.side}-${row.batch.id}`}
                  row={row}
                  amount={amountOf(row)}
                  locked={!key.ready}
                  loading={key.ready && decrypted.isLoading}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
