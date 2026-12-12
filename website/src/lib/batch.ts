import type { Hex } from "viem";

/** BatcherConfidential.BatchState, in the contract's order */
export const BatchState = { Pending: 0, Dispatched: 1, Finalized: 2, Canceled: 3 } as const;
export type BatchStateValue = (typeof BatchState)[keyof typeof BatchState];

export interface BatchInfo {
  id: bigint;
  state: BatchStateValue;
  /** Whether the aggregate was requested from the Centrifuge vault (the first dispatchBatchCallback ran) */
  requested: boolean;
  /** 9-decimal exchange rate, set when the batch settles: to-token per from-token deposited */
  exchangeRate: bigint;
  /** 9-decimal share of each deposit a claim refunds in the from-token: nonzero when the vault settled the batch
   * partly fulfilled and partly cancelled */
  refundRate: bigint;
  /** From when anyone may cancel the batch's request at the vault (unix seconds), 0 before the request */
  cancelableAt: number;
  /** The handle of the batch's unwrapped aggregate: what the KMS publicly decrypts */
  unwrapRequestId: Hex;
  /** The connected account's encrypted deposit, all zeros if it never joined */
  deposit?: Hex;
  /** Whether the connected account's claim was paid its refund (partly cancelled batches) */
  refunded?: boolean;
}

/** Where the vault stands for one batcher, the batcher being its single investor */
export interface VaultPosition {
  /** Still waiting for the pool manager, in the request's unit (assets to deposit, shares to redeem) */
  pending: bigint;
  /** Fulfilled and claimable by the batcher, in what the claim pays: shares from a deposit, assets from a redemption */
  claimable: bigint;
  /** Cancelled by the vault and returnable */
  cancelled: bigint;
  /** A cancellation was asked for and the vault has not returned the request yet */
  cancelPending: boolean;
  /** Fulfilled epochs the hub holds for the batcher that nobody pushed to the vault yet (notifyDeposit/Redeem) */
  unnotifiedClaims: number;
}

/**
 * Where a batch is in its life. The ERC-7540 asynchrony lives in `awaitingManager`; every other step can be
 * pushed by anyone, which is why the app offers it to whoever is looking. A settleable batch settles on what
 * the vault returned: all fulfilled, all cancelled, or a split of both that claims pay pro rata.
 */
export type Stage =
  | { kind: "open"; readyAt: number; empty: boolean }
  | { kind: "dispatchable" }
  | { kind: "blocked"; by: bigint }
  | { kind: "emptyReady" }
  | { kind: "decrypting" }
  | { kind: "awaitingManager"; partial: boolean; cancelling: boolean }
  | { kind: "awaitingNotify"; cancelling: boolean }
  | { kind: "settleable"; outcome: "fulfilled" | "cancelled" | "split" }
  | { kind: "finalized" }
  | { kind: "canceled" };

export function stageOf(
  batch: BatchInfo,
  ctx: { now: number; readyAt?: number; openEmpty?: boolean; inFlight?: BatchInfo; vault?: VaultPosition },
): Stage {
  switch (batch.state) {
    case BatchState.Finalized:
      return { kind: "finalized" };
    case BatchState.Canceled:
      return { kind: "canceled" };
    case BatchState.Pending: {
      const readyAt = ctx.readyAt ?? Number.MAX_SAFE_INTEGER;
      if (ctx.now < readyAt) return { kind: "open", readyAt, empty: !!ctx.openEmpty };
      if (ctx.openEmpty) return { kind: "emptyReady" };
      if (ctx.inFlight) return { kind: "blocked", by: ctx.inFlight.id };
      return { kind: "dispatchable" };
    }
  }
  // Dispatched
  if (!batch.requested) return { kind: "decrypting" };
  const vault = ctx.vault;
  if (!vault) return { kind: "awaitingManager", partial: false, cancelling: false };
  // VaultBatcher._executeRoute settles once nothing is pending and something is claimable or cancelled
  if (vault.pending === 0n && (vault.claimable > 0n || vault.cancelled > 0n)) {
    const outcome = vault.cancelled === 0n ? "fulfilled" : vault.claimable === 0n ? "cancelled" : "split";
    return { kind: "settleable", outcome };
  }
  if (vault.unnotifiedClaims > 0) return { kind: "awaitingNotify", cancelling: vault.cancelPending };
  return { kind: "awaitingManager", partial: vault.claimable > 0n, cancelling: vault.cancelPending };
}

/** The share of a deposit a 9-decimal rate gives: rounded down, as the batcher's claims compute it */
export function atRate(deposit: bigint, rate: bigint): bigint {
  return (deposit * rate) / 10n ** 9n;
}

/** The user's claim for a settled deposit, in the to-token (BatcherConfidential._claim) */
export const claimAmount = (deposit: bigint, exchangeRate: bigint) => atRate(deposit, exchangeRate);

/** What the claim refunds in the from-token for a partly cancelled batch (VaultBatcher._claim) */
export const refundAmount = (deposit: bigint, refundRate: bigint) => atRate(deposit, refundRate);

/**
 * A batch the vault filled for less than the batcher's minimum, or too little for a nonzero exchange rate:
 * Finalized at a rate of 0, its claims pay only the refund
 */
export const isRefundOnly = (batch: BatchInfo) => batch.state === BatchState.Finalized && batch.exchangeRate === 0n;

/** A cancelled batch the vault never saw: its total was under the batcher's minimum (or nothing), or it was cancelled before its request reached the vault */
export const wasTooSmall = (batch: BatchInfo) => batch.state === BatchState.Canceled && !batch.requested;

/** The share of a split batch the vault fulfilled, 9 decimals: what the refund did not take */
export const fillRate = (refundRate: bigint) => 10n ** 9n - refundRate;
