import { useSyncExternalStore } from "react";
import type { Address, Hex } from "viem";

import type { Side } from "../config/deployment";
import { STORAGE_KEY } from "./config";
import type { StepId } from "./steps";

/** What the demo knows about one side once it joined a batch (bigints as decimal strings) */
export interface SideRecord {
  batchId: string;
  /** The block of the join, where the demo starts reading the batch's events */
  joinBlock: string;
  /** The amount joined, in the from-token's 6 decimals */
  joined: string;
  joinTx: Hex;
  claimTx?: Hex;
  quitTx?: Hex;
}

/** A transaction the throwaway account sent and whose receipt the demo has not seen yet */
export interface PendingTx {
  step: StepId;
  hash: Hex;
  nonce: number;
  /** Unix ms */
  sentAt: number;
}

/**
 * One demo run, persisted in localStorage so a reload resumes it. It holds only what the chain cannot tell the
 * demo: the throwaway key, which batches it joined, and the hashes of the transactions it sent. Where the run
 * stands is derived from chain reads every time (machine.ts).
 */
export interface DemoSession {
  v: 1;
  id: string;
  /** Unix ms */
  createdAt: number;
  /** The throwaway account's key: a Sepolia key that holds test tokens and a little ETH */
  key: Hex;
  address: Address;
  /** The block the run started at, where the demo starts reading events */
  startBlock: string;
  status: "running" | "paused" | "done";
  pauseReason?: "user" | "error";
  /** DEMO_AMOUNT, 6 decimals */
  amount: string;
  fundTx?: Hex;
  funded?: boolean;
  /** Unix ms of the mint's and the shield's receipts: the decrypted balances may lag behind them */
  mintedAt?: number;
  shieldedAt?: number;
  sides: Partial<Record<Side, SideRecord>>;
  unshielded?: boolean;
  sweepTx?: Hex;
  swept?: boolean;
  /** Every transaction the throwaway account sent, by step, recorded before its receipt arrives */
  txs: Partial<Record<StepId, Hex[]>>;
  pending?: PendingTx;
  /** When each step was first seen active (unix ms): the ETA and the stall warnings count from it */
  stepSince: Partial<Record<StepId, number>>;
  error?: { step: StepId; message: string; at: number };
  /** Unix ms */
  doneAt?: number;
}

type Listener = () => void;
const listeners = new Set<Listener>();

function read(): DemoSession | undefined {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as DemoSession;
    return parsed?.v === 1 && parsed.key && parsed.address ? parsed : undefined;
  } catch {
    return undefined;
  }
}

let current: DemoSession | undefined = read();

function emit() {
  for (const listener of listeners) listener();
}

// Another tab of this browser changed the session: follow it
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    current = read();
    emit();
  });
}

export const getSession = (): DemoSession | undefined => current;

export function subscribeSession(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function saveSession(session: DemoSession) {
  current = session;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  emit();
}

/** Applies `change` to the current session; a no-op when there is none (the demo ended meanwhile) */
export function updateSession(change: (session: DemoSession) => DemoSession) {
  const session = read() ?? current;
  if (!session) return;
  saveSession(change(session));
}

export function clearSession() {
  current = undefined;
  localStorage.removeItem(STORAGE_KEY);
  emit();
}

/** Records a transaction under its step, once */
export function recordTx(step: StepId, hash: Hex) {
  updateSession((s) => {
    const list = s.txs[step] ?? [];
    return list.includes(hash) ? s : { ...s, txs: { ...s.txs, [step]: [...list, hash] } };
  });
}

export function useDemoSession(): DemoSession | undefined {
  return useSyncExternalStore(subscribeSession, getSession, getSession);
}
