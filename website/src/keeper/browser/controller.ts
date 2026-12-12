// The page's side of the browser keeper, without React: decides whether the keeper runs, starts its Web Worker,
// and keeps the latest status in a small store any code can read or subscribe to (see useKeeper.ts for React).
import { isHex, type Hex } from "viem";

import { confidentialVault, pool } from "../../config/deployment";
import { RPC_URLS } from "../../config/rpc";
import type { KeeperAddresses } from "../types.ts";
import type { FromWorker, KeeperDisabledReason, KeeperStatus, ToWorker } from "./types.ts";

const initial: KeeperStatus = {
  state: "starting",
  sides: { deposit: { side: "deposit", next: null }, redeem: { side: "redeem", next: null } },
  history: [],
  ticks: 0,
  log: [],
};

// Disabled from the start when it is: getKeeperStatus() is right before any component mounted
const disabledAtLoad = keeperDisabledReason();
let status: KeeperStatus = disabledAtLoad ? { ...initial, state: "disabled", disabledReason: disabledAtLoad } : initial;
const listeners = new Set<() => void>();
let worker: Worker | undefined;
let users = 0;
let stopTimer: ReturnType<typeof setTimeout> | undefined;

function set(next: KeeperStatus) {
  status = next;
  for (const listener of listeners) listener();
}

/** `?keeper=0` (or `off`, `false`) turns the keeper off for this page load */
export function isKeeperOptedOut(search = typeof location === "undefined" ? "" : location.search): boolean {
  const value = new URLSearchParams(search).get("keeper");
  return value !== null && ["0", "off", "false", "no"].includes(value.toLowerCase());
}

/** Why the keeper does not run on this page, or undefined when it does */
export function keeperDisabledReason(): KeeperDisabledReason | undefined {
  const key = import.meta.env.VITE_KEEPER_PRIVATE_KEY?.trim();
  if (!key) return "no-key";
  if (isKeeperOptedOut()) return "opted-out";
  if (!isHex(key) || key.length !== 66) return "invalid-key";
  if (!confidentialVault) return "no-vault";
  if (typeof Worker === "undefined") return "unsupported";
  return undefined;
}

/** The keeper's latest status */
export const getKeeperStatus = (): KeeperStatus => status;

/** Calls `listener` on every status change; returns the unsubscribe function */
export function subscribeKeeper(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Wakes the keeper now (e.g. right after the user joined a batch) and resets its backoff */
export function pokeKeeper() {
  worker?.postMessage({ type: "poke" } satisfies ToWorker);
}

function addresses(): KeeperAddresses {
  const vault = confidentialVault!;
  return {
    poolId: pool.poolId,
    shareClassId: pool.shareClassId,
    assetId: pool.assetId,
    centrifugeId: pool.centrifugeId,
    vault: pool.vault,
    hub: pool.hub,
    hubRegistry: pool.hubRegistry,
    batchRequestManager: pool.batchRequestManager,
    shareClassManager: pool.shareClassManager,
    depositBatcher: vault.depositBatcher,
    redeemBatcher: vault.redeemBatcher,
  };
}

function spawn() {
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "keeper" });
  w.addEventListener("message", (event: MessageEvent<FromWorker>) => {
    if (event.data.type === "status" && worker === w) set(event.data.status);
  });
  w.addEventListener("error", (event) => {
    if (worker !== w) return;
    set({ ...status, state: "error", lastError: { message: event.message || "The keeper worker failed to load", at: Date.now() } });
  });
  w.postMessage({
    type: "start",
    config: { privateKey: import.meta.env.VITE_KEEPER_PRIVATE_KEY!.trim() as Hex, rpcUrls: RPC_URLS, addresses: addresses() },
  } satisfies ToWorker);
  return w;
}

/**
 * Starts the keeper unless it is disabled, and returns a function that releases it. Callers share one worker:
 * it stops shortly after the last one releases it (which also rides out React StrictMode's double mount).
 */
export function startKeeper(): () => void {
  const reason = keeperDisabledReason();
  if (reason) {
    if (status.state !== "disabled") set({ ...initial, state: "disabled", disabledReason: reason });
    return () => {};
  }
  users++;
  clearTimeout(stopTimer);
  if (!worker) {
    set({ ...initial, state: "starting" });
    worker = spawn();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--users > 0) return;
    stopTimer = setTimeout(() => {
      // Terminating the worker releases its Web Lock, so another tab's keeper takes over
      worker?.terminate();
      worker = undefined;
      set(initial);
    }, 250);
  };
}
