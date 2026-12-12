// The keeper: pushes every pending step of both batchers' pipelines, so a demo needs no backend. Pure TypeScript
// over viem clients; the browser Web Worker (./browser/worker.ts) and the Node entry (../../scripts/keeper.ts)
// only supply the clients, the addresses, a public-decryption function and a logger.
//
// Every visitor's tab runs the same key, so the keeper assumes it is never alone: it re-reads the chain before
// every step, simulates before every send, holds back while another transaction of the key is unmined, and takes
// a revert, a lost nonce race or an "already known" as a sign that someone else got there first.
import type { Hex } from "viem";

import type { BatchInfo } from "../lib/batch.ts";
import {
  approveDeposits,
  approveRedeems,
  dispatchBatch,
  dispatchBatchCallback,
  issueShares,
  notify,
  revokeShares,
  type ContractCall,
} from "./actions.ts";
import { classify, describe, type Failure } from "./errors.ts";
import { readChain, type ChainSnapshot, type SideSnapshot } from "./reads.ts";
import type {
  ActionPhase,
  Keeper,
  KeeperConfig,
  KeeperCoreStatus,
  KeeperLogger,
  KeeperStep,
  KeeperTiming,
  KeeperTx,
  Side,
  SideStatus,
  TickResult,
} from "./types.ts";

export const DEFAULT_TIMING: KeeperTiming = {
  afterActionMs: 3_000,
  busyMs: 10_000,
  idleMs: 15_000,
  maxIdleMs: 60_000,
  errorMs: 10_000,
  maxErrorMs: 120_000,
  sendJitterMs: 3_000,
  receiptTimeoutMs: 180_000,
  pendingTxGraceMs: 180_000,
};

/** How many read-act rounds one tick runs at most: a whole batch cycle is six steps */
const MAX_ROUNDS = 10;
/** Pause after a confirmed transaction before re-reading, so a lagging RPC of the fallback set catches up */
const SETTLE_MS = 2_000;
/** Decryption attempts per step, the KMS answering some seconds after the dispatch is mined */
const DECRYPT_ATTEMPTS = 4;
const HISTORY = 50;
/** Fees of a replacement for a stuck transaction, in percent of the current estimate */
const REPLACEMENT_FEE_PERCENT = 150n;

const silent: KeeperLogger = { debug() {}, info() {}, warn() {}, error() {} };

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

const jitter = (ms: number, spread = 0.2) => Math.round(ms * (1 - spread + Math.random() * 2 * spread));

/** The plain-words label of a step, for logs */
export const STEP_LABEL: Record<KeeperStep, string> = {
  dispatch: "dispatch the batch",
  request: "send the request to the vault",
  approveDeposits: "approve deposits (pool manager)",
  issueShares: "issue shares (pool manager)",
  approveRedeems: "approve redemptions (pool manager)",
  revokeShares: "revoke shares (pool manager)",
  notify: "deliver the fulfilment to the vault",
  settle: "settle the batch",
};

class Skip extends Error {}

interface Plan {
  step: KeeperStep | null;
  waitingFor?: string;
}

export function createKeeper(config: KeeperConfig): Keeper {
  const { publicClient, walletClient, addresses, publicDecrypt } = config;
  const log = config.logger ?? silent;
  const sides: Side[] = config.sides ?? ["deposit", "redeem"];
  const manage = config.manage ?? true;
  const timing: KeeperTiming = { ...DEFAULT_TIMING, ...config.timing };
  const account = walletClient.account;

  /** The KMS answer per batch: the same pair serves both callbacks */
  const decrypted = new Map<string, { cleartext: bigint; proof: Hex }>();
  /** Since when an unmined transaction of the key (another keeper's, or a stuck one of ours) holds sends back */
  let pendingSince: number | undefined;
  let wake: (() => void) | undefined;
  let poked = false;
  let current: Promise<TickResult> | undefined;

  const status: KeeperCoreStatus = {
    address: account.address,
    sides: {
      deposit: { side: "deposit", next: null },
      redeem: { side: "redeem", next: null },
    },
    history: [],
    ticks: 0,
  };

  const emit = () => {
    if (!config.onStatus) return;
    config.onStatus({
      ...status,
      sides: { deposit: { ...status.sides.deposit }, redeem: { ...status.sides.redeem } },
      action: status.action && { ...status.action },
      history: [...status.history],
    });
  };

  const setPhase = (phase: ActionPhase, txHash?: Hex) => {
    if (!status.action) return;
    status.action = { ...status.action, phase, txHash: txHash ?? status.action.txHash };
    emit();
  };

  function plan(snap: SideSnapshot, chain: ChainSnapshot): Plan {
    const stage = snap.stage;
    switch (stage.kind) {
      case "dispatchable":
        return { step: "dispatch" };
      case "decrypting":
        return { step: "request" };
      case "awaitingNotify":
        return { step: "notify" };
      case "settleable":
        return { step: "settle" };
      case "awaitingManager": {
        if (!manage) return { step: null, waitingFor: "the pool manager (manager steps are off)" };
        if (!chain.isManager) return { step: null, waitingFor: "the pool manager (this key does not manage the pool)" };
        const m = chain.manager;
        // An approved epoch is issued (revoked) before anything else is approved; checked on every tick, so a
        // keeper that stopped between the two steps picks up where it left off
        if (snap.side === "deposit") {
          if (m.nowIssueEpoch < m.nowDepositEpoch) return { step: "issueShares" };
          if (m.pendingDeposit > 0n) return { step: "approveDeposits" };
        } else {
          if (m.nowRevokeEpoch < m.nowRedeemEpoch) return { step: "revokeShares" };
          if (m.pendingRedeem > 0n) return { step: "approveRedeems" };
        }
        return { step: null, waitingFor: "the hub to queue the request" };
      }
      case "open":
        return stage.empty
          ? { step: null, waitingFor: "someone to join the batch" }
          : { step: null, waitingFor: `the batch to reach its minimum age (${Math.max(0, stage.readyAt - chain.now)} s)` };
      case "emptyReady":
        return { step: null, waitingFor: "someone to join the batch" };
      case "blocked":
        return { step: null, waitingFor: `batch #${stage.by} to settle` };
      default:
        return { step: null };
    }
  }

  async function decrypt(batcher: string, batch: BatchInfo) {
    const key = `${batcher.toLowerCase()}:${batch.id}`;
    const hit = decrypted.get(key);
    if (hit) return hit;
    const handle = batch.unwrapRequestId;
    for (let attempt = 1; ; attempt++) {
      try {
        const { clearValues, decryptionProof } = await publicDecrypt([handle]);
        const found = Object.keys(clearValues).find((k) => k.toLowerCase() === handle.toLowerCase());
        if (found === undefined) throw new Error(`The relayer returned no value for ${handle}`);
        const clear = clearValues[found];
        if (typeof clear !== "bigint") throw new Error(`The relayer returned ${typeof clear} for ${handle}, not a bigint`);
        const value = { cleartext: clear, proof: decryptionProof };
        decrypted.set(key, value);
        if (decrypted.size > 20) decrypted.delete(decrypted.keys().next().value!);
        return value;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (attempt >= DECRYPT_ATTEMPTS) throw new Skip(`the Zama network has not decrypted the batch total yet (${message})`);
        log.debug(`decryption not ready (try ${attempt}): ${message}`);
        await sleep(3_000 * attempt);
      }
    }
  }

  /** Builds the step's call from fresh reads; null when there turned out to be nothing to do */
  async function build(snap: SideSnapshot, step: KeeperStep): Promise<ContractCall | null> {
    const me = account.address;
    switch (step) {
      case "dispatch":
        return dispatchBatch(snap.batcher);
      case "request":
      case "settle": {
        setPhase("decrypting");
        const { cleartext, proof } = await decrypt(snap.batcher, snap.inFlight!);
        return dispatchBatchCallback(snap.batcher, snap.batchId, cleartext, proof);
      }
      case "notify":
        return notify(publicClient, addresses, snap.side, snap.batcher, me);
      case "approveDeposits":
        return approveDeposits(publicClient, addresses, me);
      case "issueShares":
        return issueShares(publicClient, addresses, me);
      case "approveRedeems":
        return approveRedeems(publicClient, addresses, me);
      case "revokeShares":
        return revokeShares(publicClient, addresses, me);
    }
  }

  /** Simulates and sends one call, then waits for its receipt */
  async function send(snap: SideSnapshot, step: KeeperStep, call: ContractCall, startedAt: number): Promise<KeeperTx> {
    await sleep(Math.random() * timing.sendJitterMs);

    // The key's latest and pending nonces differ while one of its transactions is unmined: most likely another
    // visitor's keeper doing this very step. Let it land rather than queue a transaction that would revert.
    const [latest, pending] = await Promise.all([
      publicClient.getTransactionCount({ address: account.address, blockTag: "latest" }),
      publicClient.getTransactionCount({ address: account.address, blockTag: "pending" }),
    ]);
    let fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | undefined;
    if (pending > latest) {
      pendingSince ??= Date.now();
      if (Date.now() - pendingSince < timing.pendingTxGraceMs) throw new Skip("another transaction of the key is pending");
      // Stuck, most likely underpriced: replace it at its nonce, with fees well above today's (a replacement must
      // outbid it by 10%). If it was priced higher still, the node refuses and the next tick tries again.
      const estimate = await publicClient.estimateFeesPerGas();
      fees = {
        maxFeePerGas: (estimate.maxFeePerGas * REPLACEMENT_FEE_PERCENT) / 100n,
        maxPriorityFeePerGas: (estimate.maxPriorityFeePerGas * REPLACEMENT_FEE_PERCENT) / 100n,
      };
      log.warn(`A transaction of the key has been pending for minutes: replacing it at nonce ${latest} with higher fees`);
    } else {
      pendingSince = undefined;
    }

    setPhase("simulating");
    const { request } = await publicClient.simulateContract({ ...call, account } as Parameters<typeof publicClient.simulateContract>[0]);
    setPhase("sending");
    // The latest nonce, not the pending one: racing another keeper then fails fast ("nonce too low", "already
    // known") instead of mining a duplicate that reverts
    const hash = await walletClient.writeContract({ ...request, nonce: latest, ...fees } as Parameters<typeof walletClient.writeContract>[0]);
    const sentAt = Date.now();
    const where = `${snap.side} #${snap.batchId}: ${STEP_LABEL[step]}`;
    const data = { side: snap.side, step, batchId: String(snap.batchId), txHash: hash };
    log.info(`${where}: sent ${hash}`, data);
    setPhase("confirming", hash);

    const tx: KeeperTx = { side: snap.side, step, batchId: snap.batchId, txHash: hash, status: "unknown", startedAt, sentAt };
    try {
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: timing.receiptTimeoutMs, pollingInterval: 4_000 });
      tx.status = receipt.status;
      tx.blockNumber = receipt.blockNumber;
      tx.confirmedAt = Date.now();
      const took = ((tx.confirmedAt - startedAt) / 1000).toFixed(1);
      if (receipt.status === "success") {
        log.info(`${where}: confirmed in block ${receipt.blockNumber} (${took} s)`, { ...data, block: String(receipt.blockNumber), seconds: Number(took) });
      } else {
        // Most likely another keeper's transaction for the same step landed first
        log.warn(`${where}: reverted on chain (${hash})`, data);
      }
    } catch (error) {
      log.warn(`${where}: no receipt for ${hash} yet: ${describe(classify(error))}`, data);
    }
    status.history = [...status.history, tx].slice(-HISTORY);
    status.sides[snap.side] = { ...status.sides[snap.side], lastTx: tx };
    return tx;
  }

  /** Runs one due step. Returns the transaction, or why it did not run. */
  async function execute(snap: SideSnapshot, step: KeeperStep): Promise<KeeperTx | { skipped: string; failure?: Failure }> {
    const startedAt = Date.now();
    status.action = { side: snap.side, step, batchId: snap.batchId, phase: "simulating", startedAt };
    emit();
    try {
      const call = await build(snap, step);
      if (!call) return { skipped: "nothing to do any more" };
      return await send(snap, step, call, startedAt);
    } catch (error) {
      if (error instanceof Skip) return { skipped: error.message };
      const failure = classify(error);
      return { skipped: describe(failure), failure };
    } finally {
      status.action = undefined;
      emit();
    }
  }

  async function runTick(): Promise<TickResult> {
    status.ticks++;
    const result: TickResult = { sent: [], skipped: [], busy: false };
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let chain: ChainSnapshot;
      try {
        chain = await readChain(publicClient, addresses, sides, account.address);
      } catch (error) {
        result.error = `Could not read the chain: ${describe(classify(error))}`;
        status.lastError = { message: result.error, at: Date.now() };
        log.warn(result.error);
        emit();
        return result;
      }
      status.isManager = chain.isManager;
      status.balanceWei = chain.balance;

      const due: [SideSnapshot, KeeperStep][] = [];
      result.busy = false;
      result.wakeAt = undefined;
      for (const snap of chain.sides) {
        const { step, waitingFor } = plan(snap, chain);
        const prev: SideStatus = status.sides[snap.side];
        status.sides[snap.side] = { ...prev, batchId: snap.batchId, stage: snap.stage, next: step, waitingFor, checkedAt: Date.now() };
        if (snap.inFlight) result.busy = true;
        if (snap.stage.kind === "open" && !snap.stage.empty) {
          result.wakeAt = Math.min(result.wakeAt ?? Infinity, snap.stage.readyAt + 2);
        }
        if (step) due.push([snap, step]);
      }
      emit();
      if (due.length === 0) return result;
      if (config.dryRun) {
        for (const [snap, step] of due) {
          result.skipped.push({ side: snap.side, step, reason: "dry run" });
          log.info(`${snap.side} #${snap.batchId}: would ${STEP_LABEL[step]} (dry run)`);
        }
        return result;
      }

      let progressed = false;
      for (const [snap, step] of due) {
        const outcome = await execute(snap, step);
        if ("txHash" in outcome) {
          result.sent.push(outcome);
          if (outcome.status !== "unknown") progressed = true;
          continue;
        }
        result.skipped.push({ side: snap.side, step, reason: outcome.skipped });
        status.sides[snap.side] = { ...status.sides[snap.side], waitingFor: outcome.skipped };
        const kind = outcome.failure?.kind;
        if (kind === "funds" || kind === "unknown" || kind === "transient") {
          result.error = `${snap.side} ${step}: ${outcome.skipped}`;
          status.lastError = { message: result.error, at: Date.now() };
          (kind === "transient" ? log.warn : log.error)(result.error);
        } else {
          // A revert or a lost race: the step is already done, not due yet, or another keeper is on it
          log.info(`${snap.side} #${snap.batchId}: ${STEP_LABEL[step]}: skipped (${outcome.skipped})`);
        }
        emit();
      }
      if (!progressed) return result;
      await sleep(SETTLE_MS);
    }
    return result;
  }

  const tick = () => (current ??= runTick().finally(() => (current = undefined)));

  async function run(signal?: AbortSignal) {
    let idle = timing.idleMs;
    let backoff = timing.errorMs;
    log.info(`Keeper ${account.address} started`, { sides });
    while (!signal?.aborted) {
      const result = await tick();
      let delay: number;
      if (result.error) {
        delay = backoff;
        backoff = Math.min(backoff * 2, timing.maxErrorMs);
      } else {
        backoff = timing.errorMs;
        if (result.sent.length > 0) {
          delay = timing.afterActionMs;
          idle = timing.idleMs;
        } else if (result.busy || result.skipped.length > 0) {
          delay = timing.busyMs;
          idle = timing.idleMs;
        } else {
          delay = idle;
          idle = Math.min(Math.round(idle * 1.5), timing.maxIdleMs);
        }
      }
      if (result.wakeAt !== undefined) delay = Math.min(delay, Math.max(1_000, result.wakeAt * 1000 - Date.now()));
      // A poke during the tick asks for a fresh look right away
      delay = poked ? 0 : jitter(delay);
      status.nextCheckAt = Date.now() + delay;
      emit();
      const nap = new AbortController();
      const stop = () => nap.abort();
      signal?.addEventListener("abort", stop, { once: true });
      wake = stop;
      await sleep(delay, nap.signal);
      signal?.removeEventListener("abort", stop);
      wake = undefined;
      status.nextCheckAt = undefined;
      if (poked) {
        poked = false;
        idle = timing.idleMs;
      }
    }
    log.info("Keeper stopped");
    emit();
  }

  return {
    tick,
    run,
    poke() {
      poked = true;
      wake?.();
    },
    status: () => ({ ...status, sides: { ...status.sides }, history: [...status.history] }),
  };
}
