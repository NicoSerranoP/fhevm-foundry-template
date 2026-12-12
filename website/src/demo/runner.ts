import {
  BalanceCheckUnavailableError,
  DecryptionFailedError,
  HcuBlockLimitExceededError,
  NoCiphertextError,
  RelayerRequestFailedError,
  RpcRateLimitError,
  TransactionOutcomeUnknownError,
} from "@zama-fhe/sdk";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { decodeEventLog, type Hex, type TransactionReceipt } from "viem";

import { batcherAbi } from "../abi/generated";
import { confidentialVault, type Side } from "../config/deployment";
import type { ActionContext } from "../hooks/useAction";
import { describeError } from "../lib/errors";
import { DemoBlockedError, useDemoActions } from "./actions";
import { demoPublicClient } from "./clients";
import { RUNNER_LOCK } from "./config";
import { setActiveStep } from "./connector";
import { actionKey, type Derived } from "./machine";
import { getSession, recordTx, updateSession, type DemoSession, type PendingTx } from "./session";
import type { DemoSnapshot } from "./snapshot";
import type { StepId } from "./steps";

export type RunnerRole = "off" | "leader" | "follower";

/** What the runner is doing right now, for the panel */
export interface RunnerActivity {
  step: StepId;
  label: string;
  /** A transaction was sent and the runner waits for its receipt */
  sending: boolean;
  txHash?: Hex;
  attempt: number;
}

const RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 24_000];
/** An action is not repeated this soon after it succeeded, so the chain reads catch up with it first */
const COOLDOWN_MS = 12_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Errors worth another try: a rate-limited or flaky RPC, the Zama network still computing a ciphertext */
function isTransient(error: unknown): boolean {
  if (
    error instanceof RpcRateLimitError ||
    error instanceof RelayerRequestFailedError ||
    error instanceof DecryptionFailedError ||
    error instanceof NoCiphertextError ||
    error instanceof HcuBlockLimitExceededError ||
    error instanceof BalanceCheckUnavailableError
  )
    return true;
  const message = String((error as Error)?.message ?? error);
  return /\b(429|502|503|504)\b|rate.?limit|too many requests|timed? ?out|fetch failed|failed to fetch|network|ECONN|socket hang up|HTTP request failed/i.test(
    message,
  );
}

/**
 * One tab of the browser drives the demo: the one holding the Web Lock. Others follow the session (it is in
 * localStorage) without sending anything. The lock is retried, which also rides out StrictMode's double mount.
 */
function useRunnerLock(active: boolean): RunnerRole {
  const noLocks = typeof navigator === "undefined" || !navigator.locks;
  const [held, setRole] = useState<RunnerRole>("off");
  useEffect(() => {
    if (!active || noLocks) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const attempt = () =>
      navigator.locks.request(RUNNER_LOCK, { ifAvailable: true }, async (lock) => {
        if (cancelled) return;
        if (!lock) {
          setRole("follower");
          retry = setTimeout(attempt, 3_000);
          return;
        }
        setRole("leader");
        await held;
      });
    attempt();
    return () => {
      cancelled = true;
      clearTimeout(retry);
      release();
      setRole("off");
    };
  }, [active, noLocks]);
  if (!active) return "off";
  return noLocks ? "leader" : held;
}

/** Files what a mined transaction of the demo account did, from the batcher's events (idempotent) */
function applyReceipt(receipt: TransactionReceipt, pending: PendingTx) {
  const vault = confidentialVault!;
  const session = getSession();
  if (!session || receipt.status !== "success") return;
  if (pending.step === "setup.mint") updateSession((s) => ({ ...s, mintedAt: s.mintedAt ?? Date.now() }));
  if (pending.step === "setup.shield") updateSession((s) => ({ ...s, shieldedAt: s.shieldedAt ?? Date.now() }));
  for (const log of receipt.logs) {
    const side: Side | undefined =
      log.address.toLowerCase() === vault.depositBatcher.toLowerCase()
        ? "deposit"
        : log.address.toLowerCase() === vault.redeemBatcher.toLowerCase()
          ? "redeem"
          : undefined;
    if (!side) continue;
    let event;
    try {
      event = decodeEventLog({ abi: batcherAbi, data: log.data, topics: log.topics });
    } catch {
      continue;
    }
    const args = event.args as { batchId?: bigint; account?: Hex; amount?: unknown };
    if (args.account?.toLowerCase() !== session.address.toLowerCase() || args.batchId === undefined) continue;
    const batchId = args.batchId.toString();
    updateSession((s) => {
      const current = s.sides[side];
      if (event.eventName === "Joined" && !current)
        return {
          ...s,
          sides: {
            ...s.sides,
            [side]: {
              batchId,
              joinBlock: receipt.blockNumber.toString(),
              joined: side === "redeem" ? "0" : s.amount,
              joinTx: receipt.transactionHash,
            },
          },
        };
      if (event.eventName === "Claimed" && current?.batchId === batchId && !current.claimTx)
        return { ...s, sides: { ...s.sides, [side]: { ...current, claimTx: receipt.transactionHash } } };
      if (event.eventName === "Quit" && current?.batchId === batchId && !current.quitTx)
        return { ...s, sides: { ...s.sides, [side]: { ...current, quitTx: receipt.transactionHash } } };
      return s;
    });
  }
}

/**
 * A transaction the demo account sent before the page went away (or whose receipt the action did not wait for):
 * wait for its receipt rather than send again. If it never shows up and the account's nonce moved past it, or it
 * is too old, the demo forgets it and re-derives the step from the chain.
 */
async function resolvePending(pending: PendingTx, address: Hex): Promise<boolean> {
  const receipt = await demoPublicClient.getTransactionReceipt({ hash: pending.hash }).catch(() => undefined);
  if (receipt) {
    applyReceipt(receipt, pending);
    updateSession((s) => (s.pending?.hash === pending.hash ? { ...s, pending: undefined } : s));
    return true;
  }
  const mined = await demoPublicClient.getTransactionCount({ address, blockTag: "latest" });
  if (mined > pending.nonce || Date.now() - pending.sentAt > 150_000) {
    updateSession((s) => (s.pending?.hash === pending.hash ? { ...s, pending: undefined } : s));
    return true;
  }
  return false;
}

/** Drives the demo: every second, settles a pending transaction or takes the action the machine asks for */
export function useDemoRunner(session: DemoSession | undefined, snap: DemoSnapshot, derived: Derived | undefined) {
  const run = useDemoActions();
  const role = useRunnerLock(!!session && session.status !== "done");
  const [activity, setActivity] = useState<RunnerActivity>();
  const busy = useRef(false);
  const lastDone = useRef<{ key: string; at: number }>(undefined);
  const latest = useRef({ session, snap, derived, run, role });
  useLayoutEffect(() => {
    latest.current = { session, snap, derived, run, role };
  });

  useEffect(() => {
    const tick = async () => {
      const { session, snap, derived, run, role } = latest.current;
      if (busy.current || role !== "leader" || !session || session.status !== "running" || !derived) return;

      if (session.pending) {
        busy.current = true;
        try {
          await resolvePending(session.pending, session.address);
        } catch {
          // an RPC hiccup: try again next tick
        } finally {
          busy.current = false;
        }
        return;
      }
      if (derived.mode !== "act" || !derived.action) return;
      const action = derived.action;
      const needsWallet = action.kind !== "fund" && action.kind !== "sweep";
      if (needsWallet && !snap.connected) return;
      const key = actionKey(action);
      if (lastDone.current?.key === key && Date.now() - lastDone.current.at < COOLDOWN_MS) return;

      busy.current = true;
      const step = derived.step;
      setActiveStep(step);
      const report = (patch: Partial<RunnerActivity>) =>
        setActivity((a) => ({ step, label: derived.detail ?? "Working…", sending: false, attempt: 1, ...a, ...patch }));
      setActivity({ step, label: derived.detail ?? "Working…", sending: false, attempt: 1 });
      const ctx: ActionContext = {
        // The app's hooks ask the visitor to confirm in their wallet; the demo account signs by itself
        step: (label) => report({ label: label.startsWith("Confirm in your wallet") ? "Signing with the demo account…" : label }),
        tx: (hash) => {
          recordTx(step, hash);
          report({ sending: true, txHash: hash });
        },
      };
      try {
        for (let attempt = 1; ; attempt++) {
          try {
            await run(action, ctx);
            lastDone.current = { key, at: Date.now() };
            updateSession((s) => (s.error ? { ...s, error: undefined } : s));
            break;
          } catch (error) {
            console.error(`[demo] ${step}`, error);
            // The transaction went out but its receipt did not come back: the pending rule takes it from here
            if (error instanceof TransactionOutcomeUnknownError) break;
            const stillRunning = getSession()?.status === "running";
            if (!(error instanceof DemoBlockedError) && isTransient(error) && attempt <= RETRY_DELAYS_MS.length && stillRunning) {
              report({ label: `Retrying after a network hiccup (try ${attempt + 1})…`, attempt: attempt + 1, sending: false });
              await sleep(RETRY_DELAYS_MS[attempt - 1]);
              continue;
            }
            const message = error instanceof DemoBlockedError ? error.message : describeError(error);
            updateSession((s) => ({ ...s, status: "paused", pauseReason: "error", error: { step, message, at: Date.now() } }));
            break;
          }
        }
      } finally {
        setActiveStep(undefined);
        setActivity(undefined);
        busy.current = false;
      }
    };
    const id = setInterval(() => void tick(), 1_000);
    return () => clearInterval(id);
  }, []);

  return { role, activity };
}
