// The keeper's public types. Pure TypeScript: no React, no wagmi, no import.meta.env, so the same core runs in
// a browser Web Worker and in Node (a cron job or a backend). Relative imports carry their `.ts` extension for
// Node's type stripping.
import type { Account, Address, Chain, Hex, PublicClient, Transport, WalletClient } from "viem";

import type { Stage } from "../lib/batch.ts";

export type Side = "deposit" | "redeem";

/** Every address and id the keeper needs: the Centrifuge pool and both batchers */
export interface KeeperAddresses {
  poolId: bigint;
  shareClassId: Hex;
  assetId: bigint;
  centrifugeId: number;
  vault: Address;
  hub: Address;
  hubRegistry: Address;
  batchRequestManager: Address;
  shareClassManager: Address;
  depositBatcher: Address;
  redeemBatcher: Address;
}

/** What Zama's relayer returns for a public decryption (the shape of the SDK's `decryptPublicValues`) */
export interface PublicDecryptResult {
  /** Clear values keyed by handle (bigint for the euint64 batch totals the keeper decrypts) */
  clearValues: Readonly<Record<string, unknown>>;
  decryptionProof: Hex;
}

/** Publicly decrypts handles through Zama's relayer; the adapters wire it to `sdk.decryption.decryptPublicValues` */
export type PublicDecrypt = (handles: Hex[]) => Promise<PublicDecryptResult>;

export interface KeeperLogger {
  debug(message: string, data?: Record<string, unknown>): void;
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

/**
 * One step of the pipeline the keeper can push. Per batch: dispatch → request (1st dispatchBatchCallback) →
 * the pool manager's approve + issue (deposit) or approve + revoke (redeem) → notify → settle (2nd callback).
 */
export type KeeperStep =
  | "dispatch"
  | "request"
  | "approveDeposits"
  | "issueShares"
  | "approveRedeems"
  | "revokeShares"
  | "notify"
  | "settle";

/** Where an action is: decrypting the batch total, simulating, waiting for the wallet to send, or for the receipt */
export type ActionPhase = "decrypting" | "simulating" | "sending" | "confirming";

/** The action in progress, if any */
export interface KeeperAction {
  side: Side;
  step: KeeperStep;
  batchId: bigint;
  phase: ActionPhase;
  txHash?: Hex;
  /** Unix ms */
  startedAt: number;
}

/** A transaction the keeper sent */
export interface KeeperTx {
  side: Side;
  step: KeeperStep;
  batchId: bigint;
  txHash: Hex;
  status: "success" | "reverted" | "unknown";
  blockNumber?: bigint;
  /** Unix ms: when the step started (decryption included), when the tx was sent, when it was confirmed */
  startedAt: number;
  sentAt: number;
  confirmedAt?: number;
}

/** What the keeper last saw for one batcher, and what it would do about it */
export interface SideStatus {
  side: Side;
  /** The batch the stage is about: the one in flight at the vault if any, otherwise the open one */
  batchId?: bigint;
  /** The batch's stage, as the app's batch board derives it (src/lib/batch.ts) */
  stage?: Stage;
  /** The step the keeper takes next for this batcher, null when it has nothing to do */
  next: KeeperStep | null;
  /** Why the keeper is not acting, in plain words, when `next` is null or cannot run yet */
  waitingFor?: string;
  /** The last transaction the keeper sent for this batcher */
  lastTx?: KeeperTx;
  /** Unix ms of the last read */
  checkedAt?: number;
}

/** The core's state, as `createKeeper(...).status()` and `onStatus` report it */
export interface KeeperCoreStatus {
  address: Address;
  /** Whether the keeper's key manages the pool, i.e. may run the pool manager's steps */
  isManager?: boolean;
  /** The keeper's ETH balance, in wei */
  balanceWei?: bigint;
  sides: Record<Side, SideStatus>;
  /** The action in progress */
  action?: KeeperAction;
  /** Every transaction this keeper sent, the latest last (bounded) */
  history: KeeperTx[];
  lastError?: { message: string; at: number };
  /** Unix ms of the next check, while the loop runs */
  nextCheckAt?: number;
  ticks: number;
}

/** What one tick did */
export interface TickResult {
  /** Transactions sent and confirmed (or timed out) during the tick */
  sent: KeeperTx[];
  /** Steps that were due but did not run: their simulation reverted, the decryption was not ready, a race… */
  skipped: { side: Side; step: KeeperStep; reason: string }[];
  /** Whether a batch is somewhere in the pipeline (the loop then polls faster) */
  busy: boolean;
  /** Unix seconds at which something becomes due without anyone acting (an open batch reaching minBatchAge) */
  wakeAt?: number;
  /** Set when the tick could not read the chain or failed unexpectedly */
  error?: string;
}

export interface KeeperTiming {
  /** Delay after a tick that sent a transaction (default 3 s) */
  afterActionMs: number;
  /** Delay while a batch is in the pipeline but nothing could be done (default 10 s) */
  busyMs: number;
  /** Delay while nothing is pending, growing by 1.5× per idle tick up to `maxIdleMs` (default 15 s → 60 s) */
  idleMs: number;
  maxIdleMs: number;
  /** Delay after a failed tick, doubling up to `maxErrorMs` (default 10 s → 120 s) */
  errorMs: number;
  maxErrorMs: number;
  /** Random delay before each send, so keepers sharing the key in several browsers fall out of step (default 0–3 s) */
  sendJitterMs: number;
  /** How long to wait for a receipt before moving on (default 180 s) */
  receiptTimeoutMs: number;
  /** How long an unmined transaction of the key (another keeper's) holds this one back (default 180 s) */
  pendingTxGraceMs: number;
}

export type KeeperPublicClient = PublicClient<Transport, Chain>;
export type KeeperWalletClient = WalletClient<Transport, Chain, Account>;

export interface KeeperConfig {
  publicClient: KeeperPublicClient;
  /** Signs every transaction: a local account (private key) in both adapters */
  walletClient: KeeperWalletClient;
  addresses: KeeperAddresses;
  publicDecrypt: PublicDecrypt;
  logger?: KeeperLogger;
  /** Which batchers to keep (default both) */
  sides?: Side[];
  /** Whether to run the pool manager's steps when the key manages the pool (default true) */
  manage?: boolean;
  /** Read and plan only: report the due steps as skipped without decrypting or sending anything */
  dryRun?: boolean;
  timing?: Partial<KeeperTiming>;
  /** Called on every status change */
  onStatus?: (status: KeeperCoreStatus) => void;
}

export interface Keeper {
  /** One pass: reads both batchers and takes every step that is due, one transaction at a time */
  tick(): Promise<TickResult>;
  /** Ticks until `signal` aborts, with backoff between ticks */
  run(signal?: AbortSignal): Promise<void>;
  /** Wakes a running loop now (e.g. after the user joined a batch) and resets its backoff */
  poke(): void;
  status(): KeeperCoreStatus;
}
