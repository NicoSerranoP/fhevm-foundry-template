// The demo's state machine, pure: from the session and a chain snapshot to the step it is on and what to do next.
// No React and no I/O, so every decision can be replayed from a snapshot.
import type { Hex } from "viem";

import type { Side } from "../config/deployment";
import type { KeeperStatus, KeeperStep } from "../keeper/browser";
import { BatchState, isRefundOnly, stageOf, type BatchInfo } from "../lib/batch";
import { TYPICAL_SECONDS } from "./config";
import type { DemoSession } from "./session";
import type { DemoSnapshot } from "./snapshot";
import { sideStep, splitStep, STEP_ORDER, stepIndex, type SideStep, type StepId } from "./steps";

export type DemoAction =
  | { kind: "fund" }
  | { kind: "grantKey" }
  | { kind: "mint" }
  | { kind: "shield"; amount: bigint }
  | { kind: "join"; side: Side; amount: bigint }
  /** A permissionless batch step, taken only when no keeper does it */
  | { kind: "nudge"; side: Side; what: "dispatch" | "request" | "notify" | "settle"; batch: BatchInfo }
  | { kind: "claim"; side: Side; batchId: bigint }
  | { kind: "quit"; side: Side; batchId: bigint }
  /** Forget a cancelled batch, so the side joins the next one */
  | { kind: "rejoin"; side: Side }
  | { kind: "unshield"; amount: bigint }
  | { kind: "resumeUnshield"; unwrapTxHash: Hex }
  | { kind: "sweep" };

export type WaitingOn = "chain" | "zama" | "keeper" | "manager" | "otherBatch" | "wallet" | "balance";

export interface Derived {
  step: StepId;
  mode: "act" | "wait";
  action?: DemoAction;
  waitingOn?: WaitingOn;
  /** A live sub-status for the active step */
  detail?: string;
  /** Something the visitor should know: a stalled keeper, a missing pool manager */
  warning?: string;
}

export interface MachineInput {
  session: DemoSession;
  snap: DemoSnapshot;
  /** Unix ms */
  now: number;
  stall: { permissionless: number; manager: number };
}

const act = (step: StepId, action: DemoAction, detail?: string): Derived => ({ step, mode: "act", action, detail });
const wait = (step: StepId, waitingOn: WaitingOn, detail?: string, warning?: string): Derived => ({
  step,
  mode: "wait",
  waitingOn,
  detail,
  warning,
});

const keeperActive = (k: KeeperStatus) => k.state === "running" || k.state === "standby";

/** The keeper step that matches a demo step, for "the keeper is on it" */
export const KEEPER_STEP_FOR: Record<Side, Partial<Record<SideStep, KeeperStep>>> = {
  deposit: { dispatch: "dispatch", decrypt: "request", approve: "approveDeposits", fulfil: "issueShares", deliver: "notify", settle: "settle" },
  redeem: { dispatch: "dispatch", decrypt: "request", approve: "approveRedeems", fulfil: "revokeShares", deliver: "notify", settle: "settle" },
};

function keeperOnIt(k: KeeperStatus, side: Side, step: SideStep, batchId: bigint): boolean {
  const a = k.action;
  return !!a && a.side === side && a.batchId === batchId && a.step === KEEPER_STEP_FOR[side][step];
}

/** A step anyone may take: wait for the keeper, or take it ourselves when there is none or it stalled */
function permissionless(
  input: MachineInput,
  side: Side,
  step: SideStep,
  what: "dispatch" | "request" | "notify" | "settle",
  batch: BatchInfo,
  /** What the step does, as "to …" and as "…ing" */
  label: { to: string; ing: string },
): Derived {
  const { session, snap, now, stall } = input;
  const id = sideStep(side, step);
  const k = snap.keeper;
  if (keeperOnIt(k, side, step, batch.id)) return wait(id, "keeper", `The keeper is ${label.ing}…`);
  const since = session.stepSince[id] ?? now;
  const stalled = now - since > stall.permissionless;
  if (keeperActive(k) && !stalled) return wait(id, "keeper", `Waiting for the keeper to ${label.to}…`);
  return act(id, { kind: "nudge", side, what, batch }, keeperActive(k) ? "The keeper is slow: taking this step ourselves…" : `No keeper on this page: ${label.ing} ourselves…`);
}

function managerStep(input: MachineInput, side: Side, batchId: bigint): Derived {
  const { session, snap, now, stall } = input;
  const links = snap.logs.links[side];
  // The batcher's vault reads trail the hub's events by a poll: an issue (revoke) already seen is not undone by them
  if (links.fulfil) return wait(sideStep(side, "deliver"), "chain", "Fulfilled by the pool manager; reading the vault…");
  const step = snap.sides[side].approvedAwaitingFulfil || links.approve ? "fulfil" : "approve";
  const id = sideStep(side, step);
  const k = snap.keeper;
  const verb = step === "approve" ? "approve the request" : side === "deposit" ? "issue the shares" : "revoke the shares";
  if (keeperOnIt(k, side, step, batchId)) return wait(id, "manager", `The pool manager (keeper) is about to ${verb}…`);
  if (!keeperActive(k))
    return wait(
      id,
      "manager",
      `Waiting for the pool manager to ${verb}.`,
      "No keeper runs on this page (?keeper=0 or no key), so no pool manager will act unless a keeper runs in another tab or browser.",
    );
  if (k.isManager === false)
    return wait(id, "manager", `Waiting for the pool manager to ${verb}.`, "The keeper's key does not manage this pool, so it cannot approve.");
  const since = session.stepSince[id] ?? now;
  const warning =
    now - since > stall.manager
      ? `The pool manager bot has not acted for ${Math.round((now - since) / 60_000)} min. It runs only while this site is open somewhere: keep this tab open, or reload it.`
      : undefined;
  return wait(id, "manager", `Waiting for the pool manager (the keeper) to ${verb}…`, warning);
}

/** The step after the latest one the chain's events show, while the batch's own reads are loading */
function lastLinked(snap: DemoSnapshot, side: Side): StepId {
  const links = snap.logs.links[side];
  const order: SideStep[] = ["settle", "deliver", "fulfil", "approve", "decrypt", "dispatch"];
  const next: Record<string, SideStep> = { settle: "claim", deliver: "settle", fulfil: "deliver", approve: "fulfil", decrypt: "approve", dispatch: "decrypt" };
  const latest = order.find((step) => links[step]);
  return sideStep(side, latest ? next[latest] : "window");
}

/** A dispatched batch: the request, the pool manager's steps, the delivery and the settlement */
function deriveDispatched(input: MachineInput, side: Side, b: BatchInfo): Derived {
  const s = input.snap.sides[side];
  const nowSec = Math.floor(input.now / 1000);
  if (!b.requested)
    return permissionless(input, side, "decrypt", "request", b, {
      to: "decrypt the total and send it to the vault",
      ing: "decrypting the total and sending it to the vault",
    });
  const stage = stageOf(b, { now: nowSec, vault: s.position });
  if (stage.kind === "awaitingManager") return managerStep(input, side, b.id);
  if (stage.kind === "awaitingNotify")
    return permissionless(input, side, "deliver", "notify", b, {
      to: "deliver the fulfilment to the vault",
      ing: "delivering the fulfilment to the vault",
    });
  if (stage.kind === "settleable")
    return permissionless(input, side, "settle", "settle", b, { to: "settle the batch", ing: "settling the batch" });
  return wait(sideStep(side, "deliver"), "chain");
}

/** Where one side's batch stands; `complete` once its output is claimed and visible */
function deriveSide(input: MachineInput, side: Side): Derived | "complete" {
  const { session, snap, now } = input;
  const record = session.sides[side]!;
  const batchId = BigInt(record.batchId);
  const s = snap.sides[side];
  const b = s.batch;
  const nowSec = Math.floor(now / 1000);
  const claimed = !!record.claimTx || snap.logs.claimed[side];
  const quit = !!record.quitTx || snap.logs.quit[side];

  if (claimed) {
    // The claim paid the to-token encrypted: the side is done once the balance shows it (decrypted for us only)
    const output = side === "deposit" ? snap.cShare : snap.cUSDC;
    if (side === "redeem" && (session.unshielded || (session.txs["finish.unshield"]?.length ?? 0) > 0 || snap.pendingUnshield))
      return "complete";
    if (output === undefined) return wait(sideStep(side, "reveal"), "zama", "Decrypting your new balance with your privacy key…");
    if (output > 0n) return "complete";
    // A refund-only deposit pays cUSDC back, no shares: nothing to redeem
    if (side === "deposit" && b && isRefundOnly(b)) return "complete";
    return wait(sideStep(side, "reveal"), "zama", "Waiting for the claimed balance to show up…");
  }
  if (!b) return wait(lastLinked(snap, side), "chain", `Reading batch #${batchId}…`);

  switch (b.state) {
    case BatchState.Pending: {
      if (s.readyAt === undefined) return wait(sideStep(side, "window"), "chain", `Reading batch #${batchId}…`);
      if (nowSec < s.readyAt) return wait(sideStep(side, "window"), "chain", `Batch #${batchId} gathers ${side}s until it is ${s.minBatchAge ?? 120} s old`);
      if (s.inFlight && s.inFlight.id !== batchId)
        return wait(sideStep(side, "window"), "otherBatch", `Batch #${s.inFlight.id} (another visitor's) is still at the vault; batch #${batchId} goes next.`);
      return permissionless(input, side, "dispatch", "dispatch", b, { to: "dispatch the batch", ing: "dispatching the batch" });
    }
    case BatchState.Dispatched: {
      // Each read polls on its own: never go back behind a step the chain's events already show
      const derived = deriveDispatched(input, side, b);
      const floor = lastLinked(snap, side);
      return stepIndex(derived.step) < stepIndex(floor) ? wait(floor, "chain", `Reading batch #${batchId}…`) : derived;
    }
    case BatchState.Finalized: {
      if (isRefundOnly(b) && b.refunded) return wait(sideStep(side, "claim"), "chain", "Refund paid; reading it…");
      return act(sideStep(side, "claim"), { kind: "claim", side, batchId }, "Claiming your output…");
    }
    case BatchState.Canceled: {
      if (!quit)
        return act(sideStep(side, "settle"), { kind: "quit", side, batchId }, "The batch was cancelled (its total was under the 1 USDC minimum): taking the deposit back…");
      return act(sideStep(side, "join"), { kind: "rejoin", side }, "Rejoining the next batch…");
    }
  }
  return wait(sideStep(side, "window"), "chain");
}

/** The step the demo is on, and what to do about it */
export function deriveStep(input: MachineInput): Derived {
  const derived = deriveRaw(input);
  // Everything but the faucet's funding and the sweep signs as the demo account: wait while the app shows another
  const needsWallet = derived.action && derived.action.kind !== "fund" && derived.action.kind !== "sweep";
  if (derived.mode === "act" && needsWallet && !input.snap.connected)
    return wait(derived.step, "wallet", "Waiting for the demo account to be the app's current account again…");
  return derived;
}

function deriveRaw(input: MachineInput): Derived {
  const { session, snap, now } = input;
  const amount = BigInt(session.amount);

  if (session.status === "done" || session.swept) return wait("done", "chain");

  // Latest milestone first: a run that got further must never redo an earlier step from stale balances
  if (session.sides.redeem) {
    const r = deriveSide(input, "redeem");
    if (r !== "complete") return r;
    return deriveFinish(input);
  }
  if (session.sides.deposit) {
    const d = deriveSide(input, "deposit");
    if (d !== "complete") return d;
    if (!snap.connected) return wait("redeem.join", "wallet");
    if (snap.cShare === undefined) return wait("redeem.join", "zama", "Decrypting your cTSHARE balance…");
    if (snap.cShare === 0n) return deriveFinish(input);
    return act("redeem.join", { kind: "join", side: "redeem", amount: snap.cShare }, "Encrypting your cTSHARE amount in the browser…");
  }

  // Setup
  if (!session.funded) return act("setup.fund", { kind: "fund" }, "Sending a little test ETH from the demo faucet…");
  if (!snap.connected) return wait("setup.key", "wallet");
  if (!snap.keyReady) return act("setup.key", { kind: "grantKey" }, "Signing the privacy key (no gas)…");
  const c = snap.cUSDC;
  const u = snap.usdcBalance;
  if (c !== undefined && c >= amount)
    return act("deposit.join", { kind: "join", side: "deposit", amount }, "Encrypting the amount in the browser…");
  if (u === undefined) return wait("setup.mint", "chain", "Reading your balances…");
  if (u >= amount) return act("setup.shield", { kind: "shield", amount }, "Shielding USDC into cUSDC…");
  // Shielded (or minted) once: from here only a balance has to show up. Never mint again: a slow or failing
  // decryption would otherwise loop mint and shield until the gas runs out
  if (session.shieldedAt) {
    const slow = now - session.shieldedAt > 180_000;
    return wait(
      "setup.shield",
      "zama",
      c === undefined ? "Decrypting your new cUSDC balance…" : "Waiting for the Zama network to make your new cUSDC balance decryptable…",
      snap.balanceFailed
        ? "Decrypting the balance failed; the demo keeps retrying. If this lasts, reload the page."
        : slow
          ? "Your cUSDC balance is taking unusually long to show up; the demo keeps waiting."
          : undefined,
    );
  }
  if (session.mintedAt)
    return wait(
      "setup.mint",
      "chain",
      "Reading your USDC balance…",
      now - session.mintedAt > 120_000 ? "The minted USDC is taking unusually long to show up; the demo keeps waiting." : undefined,
    );
  return act("setup.mint", { kind: "mint" }, "Minting test USDC…");
}

function deriveFinish(input: MachineInput): Derived {
  const { session, snap } = input;
  if (session.unshielded) return act("finish.sweep", { kind: "sweep" }, "Sending the leftover test ETH back to the demo faucet…");
  if (!snap.connected) return wait("finish.unshield", "wallet");
  if (snap.pendingUnshield) return act("finish.unshield", { kind: "resumeUnshield", unwrapTxHash: snap.pendingUnshield }, "Finishing the unshield…");
  const c = snap.cUSDC;
  if (c === undefined) return wait("finish.unshield", "zama", "Decrypting your cUSDC balance…");
  if (c > 0n) return act("finish.unshield", { kind: "unshield", amount: c }, "Unshielding cUSDC back to USDC…");
  // Nothing left to unshield: done with it (an unshield that completed before a reload lands here too)
  if ((session.txs["finish.unshield"]?.length ?? 0) > 0 || (snap.usdcBalance ?? 0n) > 0n)
    return act("finish.sweep", { kind: "sweep" }, "Sending the leftover test ETH back to the demo faucet…");
  return wait("finish.unshield", "zama", "Waiting for your cUSDC balance…");
}

/** A stable key for an action, so the runner does not repeat one before the chain reads catch up */
export function actionKey(action: DemoAction): string {
  switch (action.kind) {
    case "join":
    case "rejoin":
      return `${action.kind}:${action.side}`;
    case "nudge":
      return `nudge:${action.side}:${action.what}:${action.batch.id}`;
    case "claim":
    case "quit":
      return `${action.kind}:${action.side}:${action.batchId}`;
    default:
      return action.kind;
  }
}

/** Seconds left, roughly: the typical duration of every step still ahead, the live batch window included */
export function estimateRemaining(input: MachineInput, derived: Derived): number {
  const { session, snap, now } = input;
  const at = stepIndex(derived.step);
  if (derived.step === "done") return 0;
  const typical = (step: StepId) => {
    const split = splitStep(step);
    return TYPICAL_SECONDS[split ? split.step : step] ?? 15;
  };
  let total = 0;
  for (let i = at; i < STEP_ORDER.length - 1; i++) {
    const step = STEP_ORDER[i];
    const split = splitStep(step);
    if (split?.step === "window") {
      const s = snap.sides[split.side];
      const age = s.minBatchAge ?? 120;
      const left = i === at && s.readyAt !== undefined ? s.readyAt - Math.floor(now / 1000) : session.sides[split.side] ? 0 : age;
      total += Math.max(0, left);
      if (i === at && derived.waitingOn === "otherBatch") total += 90;
      continue;
    }
    if (i === at) {
      const since = session.stepSince[step] ?? now;
      total += Math.max(5, typical(step) - (now - since) / 1000);
    } else total += typical(step);
  }
  return Math.round(total);
}
