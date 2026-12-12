// The browser keeper's status and the messages between the page and its Web Worker.
import type { Address, Hex } from "viem";

import type { KeeperAddresses, KeeperCoreStatus, Side } from "../types.ts";

/**
 * - `disabled`: no key, an invalid key, `?keeper=0`, no deployed vault, or no Web Worker support (`disabledReason`)
 * - `starting`: the worker is loading
 * - `standby`: another tab of this browser runs the keeper; `sides`/`action`/`history` mirror that tab's keeper
 * - `running`: this tab runs the keeper
 * - `error`: the worker crashed (`lastError`)
 */
export type KeeperState = "disabled" | "starting" | "standby" | "running" | "error";

export type KeeperDisabledReason = "no-key" | "invalid-key" | "opted-out" | "no-vault" | "unsupported";

export interface KeeperLogEntry {
  /** Unix ms */
  at: number;
  level: "debug" | "info" | "warn" | "error";
  message: string;
  data?: Record<string, unknown>;
}

export interface KeeperStatus extends Omit<KeeperCoreStatus, "address"> {
  state: KeeperState;
  disabledReason?: KeeperDisabledReason;
  /** The keeper's address, once the worker started */
  address?: Address;
  /** In standby: whether `sides`/`action`/`history` come from the tab that runs the keeper */
  mirrored?: boolean;
  /** The latest log lines, oldest first (bounded) */
  log: KeeperLogEntry[];
}

export interface WorkerStartConfig {
  privateKey: Hex;
  /** Tried in order: the dedicated RPC first, then the public fallbacks */
  rpcUrls: string[];
  addresses: KeeperAddresses;
  sides?: Side[];
}

export type ToWorker = { type: "start"; config: WorkerStartConfig } | { type: "poke" } | { type: "stop" };

export type FromWorker = { type: "status"; status: KeeperStatus };

/** The Web Lock that keeps one keeper per browser, and the channel the running one shares its status on */
export const KEEPER_LOCK = "confidential-vault-keeper";
