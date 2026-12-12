import type { ReactNode } from "react";
import { useAccount } from "wagmi";

import { SHARE_DECIMALS, TOKEN_DECIMALS } from "../config/deployment";
import { useAction } from "../hooks/useAction";
import { useBatchActions } from "../hooks/useBatchActions";
import { useGate } from "../hooks/useGate";
import type { BatcherState } from "../hooks/useBatcher";
import { useNow } from "../hooks/useNow";
import { useParticipants } from "../hooks/useParticipants";
import { useKeeperStatus, type KeeperAction, type KeeperStep } from "../keeper/browser";
import { BatchState, fillRate, isRefundOnly, stageOf, wasTooSmall, type BatchInfo, type Stage } from "../lib/batch";
import { explorerTx, formatAmount, formatDuration, formatPercent, formatRate, formatTime } from "../lib/format";
import { ActionButton, ActionError, CheckIcon, ClockIcon, Spinner, UsersIcon } from "./ui";

type StepStatus = "done" | "active" | "pending";

/**
 * One step of the batch's timeline. Its body (explanation and button) shows only while the step is the active
 * one; a done step shows a one-line summary instead, so no button stays live on a step that already happened.
 */
function Step({ status, title, summary, children }: { status: StepStatus; title: string; summary?: ReactNode; children?: ReactNode }) {
  return (
    <li className={status}>
      <span className="tl-dot">{status === "done" ? <CheckIcon /> : status === "active" ? <Spinner /> : null}</span>
      <div>
        <div className="tl-title">{title}</div>
        {status === "active" && children && <div className="tl-body">{children}</div>}
        {status === "done" && summary && <div className="tl-body faint">{summary}</div>}
      </div>
    </li>
  );
}

/** Shown instead of a step's button while the keeper is taking that very step, so visitors don't race it */
function KeeperBusy({ action }: { action: KeeperAction }) {
  return (
    <span className="row small muted" style={{ gap: 6 }}>
      <Spinner /> Keeper is on it ({action.phase})…
      {action.txHash && (
        <a href={explorerTx(action.txHash)} target="_blank" rel="noreferrer">
          tx ↗
        </a>
      )}
    </span>
  );
}

const ORDER: Stage["kind"][] = ["decrypting", "awaitingManager", "awaitingNotify", "settleable"];

function status(stage: Stage, step: Stage["kind"]): StepStatus {
  const at = ORDER.indexOf(stage.kind);
  const mine = ORDER.indexOf(step);
  if (at > mine) return "done";
  return at === mine ? "active" : "pending";
}

/** What settling does, for the outcome the vault's position allows */
function settleText(stage: Stage, isDeposit: boolean, fromSymbol: string): string {
  const proceeds = isDeposit ? "shares" : "USDC";
  if (stage.kind === "settleable" && stage.outcome === "cancelled")
    return "The vault returned the whole request: settling cancels the batch and opens refunds.";
  if (stage.kind === "settleable" && stage.outcome === "split")
    return `The pool manager approved part of the request and the vault returned the rest: settling claims the ${proceeds}, wraps the returned part back into ${fromSymbol}, and fixes both rates. Every claim pays the same share of each.`;
  return `The batch claims its ${proceeds} and fixes everyone's exchange rate.`;
}

/**
 * Cancelling the batch's request at the vault: the owner may at any time, anyone once the pool manager has let
 * it sit past the batcher's callback deadline. What the manager approved still settles; the rest comes back.
 */
function CancelRequest({ batcher, batch, stage, canAct }: { batcher: BatcherState; batch: BatchInfo; stage: Stage; canAct: boolean }) {
  const { cfg, position, owner, callbackDeadline } = batcher;
  const { address: account } = useAccount();
  const now = useNow();
  const actions = useBatchActions(cfg);
  const cancelAction = useAction();

  if (stage.kind !== "awaitingManager" && stage.kind !== "awaitingNotify") return null;
  if (stage.cancelling) {
    return (
      <p className="hint">
        Cancellation requested. The vault returns what the pool manager has not approved
        {stage.kind === "awaitingNotify" ? ", together with the approved part once it is delivered." : "."}
      </p>
    );
  }
  if (!position || position.pending === 0n || batch.cancelableAt === 0) return null;

  const isOwner = !!account && !!owner && account.toLowerCase() === owner.toLowerCase();
  const open = now >= batch.cancelableAt;
  if (!open && !isOwner) {
    return (
      <p className="hint">
        If the pool manager has not settled it by {formatTime(batch.cancelableAt)}, anyone can cancel this request
        and the unapproved part comes back to the batch.
      </p>
    );
  }

  const why = open
    ? `The pool manager has not settled this request within ${callbackDeadline !== undefined ? formatDuration(Number(callbackDeadline)) : "the deadline"}, so anyone can cancel it.`
    : "As the batcher's owner, you can cancel this request at any time.";
  return (
    <div className="panel stack-sm">
      <span className="small">
        {why} The vault returns what the manager has not approved; anything approved still settles, and claims pay
        both.
      </span>
      {canAct && (
        <div>
          <ActionButton
            small
            variant="secondary"
            action={cancelAction}
            onRun={() =>
              cancelAction.run((ctx) => actions.cancel(ctx, batch.id), {
                success: `Cancellation of batch #${batch.id} requested`,
                successBody: "Settle the batch once the vault returns the request.",
              })
            }
          >
            Cancel request
          </ActionButton>
        </div>
      )}
      <ActionError action={cancelAction} />
    </div>
  );
}

/** One batcher: its open batch filling up, and the batch the Centrifuge vault is processing */
export function BatchCard({ batcher }: { batcher: BatcherState }) {
  const { cfg, open, inFlight, lastSettled, position, readyAt, minBatchAge, openEmpty, minAssets } = batcher;
  const minimum = minAssets !== undefined ? `${formatAmount(minAssets)} USDC` : "the minimum";
  const isDeposit = cfg.side === "deposit";
  const now = useNow();
  const gate = useGate();
  const actions = useBatchActions(cfg);
  const dispatchAction = useAction();
  const requestAction = useAction();
  const notifyAction = useAction();
  const settleAction = useAction();

  const openedAt = readyAt !== undefined && minBatchAge !== undefined ? readyAt - Number(minBatchAge) : undefined;
  const participants = useParticipants(cfg.batcher, open?.id, openedAt);
  const canAct = gate === "ready" || gate === "key";
  const keeper = useKeeperStatus();
  /** The keeper's action, when it is taking `step` for `batchId` right now */
  const keeperDoing = (step: KeeperStep, batchId: bigint | undefined) => {
    const a = keeper.action;
    return a && a.side === cfg.side && a.step === step && a.batchId === batchId ? a : undefined;
  };

  const openStage = open ? stageOf(open, { now, readyAt, openEmpty, inFlight }) : undefined;
  const flightStage = inFlight ? stageOf(inFlight, { now, vault: position }) : undefined;

  const age = minBatchAge !== undefined ? Number(minBatchAge) : 0;
  const elapsed = openedAt !== undefined ? now - openedAt : 0;
  const progress = age > 0 ? Math.min(100, Math.max(0, (elapsed / age) * 100)) : 100;

  // The vault counts a deposit request in assets and a redemption in shares
  const requestUnit = isDeposit ? { decimals: TOKEN_DECIMALS, symbol: "USDC" } : { decimals: SHARE_DECIMALS, symbol: "TSHARE" };

  return (
    <article className="card" aria-label={`${cfg.title} batches`} data-demo-anchor={`${cfg.side}-batch`}>
      <div className="card-head">
        <div>
          <h3 className="card-title">{cfg.title} batches</h3>
          <p>
            {cfg.fromSymbol} in, {cfg.toSymbol} out
          </p>
        </div>
        {age > 0 && <span className="tag tag-public">Window {formatDuration(age)}</span>}
      </div>

      {/* The open batch */}
      <div className="panel batch-open">
        <div className="row-between">
          <strong>Open · batch #{open?.id.toString() ?? "…"}</strong>
          <span className="row faint small" style={{ gap: 5 }}>
            <UsersIcon /> {participants.data ?? "–"} joined
          </span>
        </div>
        <div className="progress" aria-hidden="true">
          <div style={{ width: `${progress}%` }} />
        </div>
        <div className="row-between small">
          <span className="row muted" style={{ gap: 6 }}>
            <ClockIcon />
            {openStage?.kind === "open" && `Dispatchable in ${formatDuration(openStage.readyAt - now)}`}
            {openStage?.kind === "dispatchable" && "Ready to dispatch"}
            {openStage?.kind === "emptyReady" && "Waiting for the first participant"}
            {openStage?.kind === "blocked" && `Waits for batch #${openStage.by} to settle`}
            {!openStage && "Loading…"}
          </span>
          {canAct &&
            (openStage?.kind === "dispatchable" || dispatchAction.pending) &&
            (!dispatchAction.pending && keeperDoing("dispatch", open?.id) ? (
              <KeeperBusy action={keeperDoing("dispatch", open?.id)!} />
            ) : (
              <ActionButton
                small
                action={dispatchAction}
                onRun={() =>
                  dispatchAction.run((ctx) => actions.dispatch(ctx), {
                    success: `Batch #${open!.id} dispatched`,
                    successBody: "The combined total is being revealed. It can then be sent to the Centrifuge pool.",
                  })
                }
              >
                Send batch for processing
              </ActionButton>
            ))}
        </div>
        <ActionError action={dispatchAction} />
      </div>

      {/* The batch at the vault */}
      <div className="divider" />
      {inFlight && flightStage ? (
        <div className="stack-sm">
          <div className="row-between">
            <strong>At the vault · batch #{inFlight.id.toString()}</strong>
            <span className="tag tag-accent">In progress</span>
          </div>
          <ol className="timeline">
            <Step status="done" title="Batch sent: revealing its combined total" />
            <Step
              status={status(flightStage, "decrypting")}
              title={`Total requested from the Centrifuge vault`}
              summary="The Zama network decrypted the total; it was requested from the vault."
            >
              <span>The Zama network decrypts the batch total (never the individual amounts).</span>
              {canAct && (flightStage.kind === "decrypting" || requestAction.pending) && (
                <div>
                  {!requestAction.pending && keeperDoing("request", inFlight.id) ? (
                    <KeeperBusy action={keeperDoing("request", inFlight.id)!} />
                  ) : (
                    <ActionButton
                      small
                      action={requestAction}
                      onRun={() =>
                        requestAction.run((ctx) => actions.callback(ctx, inFlight), {
                          success: (total) => `Requested ${formatAmount(total)} ${cfg.fromSymbol} from the vault`,
                        })
                      }
                    >
                      Reveal total & send to pool
                    </ActionButton>
                  )}
                </div>
              )}
              <ActionError action={requestAction} />
            </Step>
            <Step
              status={status(flightStage, "awaitingManager")}
              title="Pool manager approval"
              summary={`The pool manager approved and ${isDeposit ? "issued the shares" : "revoked the shares"}.`}
            >
              <span>
                The pool manager reviews the request and processes it separately. This can take some time.
                {flightStage.kind === "awaitingManager" && flightStage.partial && " Partly fulfilled so far."}
              </span>
              {position && (
                <dl className="kv">
                  <dt>Pending at the vault</dt>
                  <dd>
                    {formatAmount(position.pending, requestUnit.decimals)} {requestUnit.symbol}
                  </dd>
                </dl>
              )}
            </Step>
            <Step
              status={status(flightStage, "awaitingNotify")}
              title="Fulfilment delivered to the vault"
              summary="Delivered: the vault holds the batch's output."
            >
              <span>The pool approved and {isDeposit ? "issued the shares" : "revoked the shares"}. Anyone can record the result here.</span>
              {canAct && (flightStage.kind === "awaitingNotify" || notifyAction.pending) && (
                <div>
                  {!notifyAction.pending && keeperDoing("notify", inFlight.id) ? (
                    <KeeperBusy action={keeperDoing("notify", inFlight.id)!} />
                  ) : (
                    <ActionButton
                      small
                      action={notifyAction}
                      onRun={() => notifyAction.run((ctx) => actions.notify(ctx), { success: "Fulfilment delivered" })}
                    >
                      Record pool result
                    </ActionButton>
                  )}
                </div>
              )}
              <ActionError action={notifyAction} />
            </Step>
            <Step status={status(flightStage, "settleable")} title="Settle: claims open">
              <span>{settleText(flightStage, isDeposit, cfg.fromSymbol)}</span>
              {canAct && (flightStage.kind === "settleable" || settleAction.pending) && (
                <div className="stack-sm">
                  {!settleAction.pending && keeperDoing("settle", inFlight.id) ? (
                    <KeeperBusy action={keeperDoing("settle", inFlight.id)!} />
                  ) : (
                    <ActionButton
                      small
                      action={settleAction}
                      onRun={() =>
                        settleAction.run((ctx) => actions.callback(ctx, inFlight), {
                          success: `Batch #${inFlight.id} settled`,
                          successBody: "Participants can claim now.",
                        })
                      }
                    >
                      Complete batch & open claims
                    </ActionButton>
                  )}
                  <span className="hint">
                    The final step makes your individual claims available.
                  </span>
                </div>
              )}
              <ActionError action={settleAction} />
            </Step>
          </ol>
          <CancelRequest batcher={batcher} batch={inFlight} stage={flightStage} canAct={canAct} />
        </div>
      ) : lastSettled ? (
        <div className="row-between small">
          <span>
            <strong>Batch #{lastSettled.id.toString()}</strong>{" "}
            {isRefundOnly(lastSettled) ? (
              <span className="muted">settled refund-only · the vault filled too little to distribute</span>
            ) : wasTooSmall(lastSettled) ? (
              <span className="muted">cancelled before the vault · under the {minimum} minimum or cancelled, refunds open</span>
            ) : lastSettled.state === BatchState.Finalized && lastSettled.refundRate > 0n ? (
              <span className="muted">
                settled · {formatPercent(fillRate(lastSettled.refundRate))} filled,{" "}
                {formatPercent(lastSettled.refundRate)} refunded in {cfg.fromSymbol}
              </span>
            ) : lastSettled.state === BatchState.Finalized ? (
              <span className="muted">
                settled · 1 {cfg.fromSymbol} = {formatRate(lastSettled.exchangeRate)} {cfg.toSymbol}
              </span>
            ) : (
              <span className="muted">cancelled · refunds open</span>
            )}
          </span>
          <span className="tag tag-ok">Claims open</span>
        </div>
      ) : (
        <p className="small faint">No batch has been dispatched yet.</p>
      )}
      {batcher.error && <p className="hint">Could not read the batcher right now; retrying.</p>}
      {readyAt !== undefined && openStage?.kind === "open" && (
        <p className="hint" style={{ marginTop: 10 }}>
          Opened {formatTime(readyAt - age)}. Anyone may dispatch it from {formatTime(readyAt)}. A batch worth under{" "}
          {minimum} in total is cancelled instead of sent to the vault, and everyone gets their deposit back.
        </p>
      )}
    </article>
  );
}
