// The keeper's browser adapter: a module Web Worker that runs the core loop off the main thread, public
// decryption included (the Zama SDK's `web()` relayer works inside a worker; the keeper never encrypts, so its
// encryption offload stays off). One tab per browser runs it: the worker holds a Web Lock while the loop runs, and
// a terminated worker releases it, so another tab's worker takes over. The running keeper shares its status on a
// BroadcastChannel, which waiting tabs mirror.
import { web } from "@zama-fhe/sdk/web";
import { createPublicClient, createWalletClient, fallback, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import { createKeeper } from "../keeper.ts";
import type { Keeper, KeeperCoreStatus, KeeperLogger } from "../types.ts";
import { createPublicDecrypt } from "../zama.ts";
import { KEEPER_LOCK, type FromWorker, type KeeperLogEntry, type KeeperState, type KeeperStatus, type ToWorker, type WorkerStartConfig } from "./types.ts";

const LOG_SIZE = 100;

let keeper: Keeper | undefined;
let state: KeeperState = "starting";
let core: KeeperCoreStatus | undefined;
let mirrored: KeeperStatus | undefined;
let log: KeeperLogEntry[] = [];
let crash: { message: string; at: number } | undefined;
const stop = new AbortController();
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(KEEPER_LOCK) : undefined;

function snapshot(): KeeperStatus {
  // A waiting tab shows what the running one reported
  const source = state === "standby" && mirrored ? mirrored : core;
  return {
    sides: { deposit: { side: "deposit", next: null }, redeem: { side: "redeem", next: null } },
    history: [],
    ticks: 0,
    ...source,
    state,
    address: core?.address ?? source?.address,
    mirrored: state === "standby" && !!mirrored,
    lastError: crash ?? source?.lastError,
    log: state === "standby" && mirrored ? mirrored.log : log,
  };
}

function post() {
  const status = snapshot();
  self.postMessage({ type: "status", status } satisfies FromWorker);
  if (state === "running") channel?.postMessage(status);
}

const write =
  (level: KeeperLogEntry["level"]) =>
  (message: string, data?: Record<string, unknown>) => {
    log = [...log, { at: Date.now(), level, message, data }].slice(-LOG_SIZE);
    if (level !== "debug") console[level === "info" ? "log" : level](`[keeper] ${message}`);
    post();
  };
const logger: KeeperLogger = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };

async function start(config: WorkerStartConfig) {
  const account = privateKeyToAccount(config.privateKey);
  const transport = fallback(config.rpcUrls.map((url) => http(url, { retryCount: 2, timeout: 20_000 })));
  const publicClient = createPublicClient({ chain: sepolia, transport });
  const walletClient = createWalletClient({ account, chain: sepolia, transport });
  const { publicDecrypt } = createPublicDecrypt({
    publicClient,
    rpcUrl: config.rpcUrls[0],
    relayer: web({ offloadEncrypt: false }),
  });
  keeper = createKeeper({
    publicClient,
    walletClient,
    addresses: config.addresses,
    publicDecrypt,
    logger,
    sides: config.sides,
    onStatus: (status) => {
      core = status;
      post();
    },
  });
  core = keeper.status();

  const run = async () => {
    state = "running";
    mirrored = undefined;
    post();
    await keeper!.run(stop.signal);
  };
  if (!navigator.locks) {
    logger.warn("Web Locks are unavailable: running without the one-keeper-per-browser lock");
    return run();
  }
  state = "standby";
  channel?.addEventListener("message", (event: MessageEvent<KeeperStatus>) => {
    if (state !== "standby") return;
    mirrored = event.data;
    post();
  });
  post();
  try {
    await navigator.locks.request(KEEPER_LOCK, { signal: stop.signal }, run);
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  }
}

self.addEventListener("message", (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === "start" && !keeper) {
    start(message.config).catch((error: unknown) => {
      state = "error";
      crash = { message: String((error as Error)?.message ?? error), at: Date.now() };
      logger.error(`Keeper crashed: ${crash.message}`);
    });
  } else if (message.type === "poke") {
    keeper?.poke();
  } else if (message.type === "stop") {
    stop.abort();
  }
});
