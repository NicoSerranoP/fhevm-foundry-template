#!/usr/bin/env node
// The keeper from Node, for a cron job or a backend: the same core the website runs in a Web Worker
// (src/keeper/), with Zama's `node()` relayer for public decryption. Node 24 runs this file as is (type stripping).
//
//   npm run keeper                     one tick: take every step that is due, then exit
//   npm run keeper -- --loop           keep running, with the same polling and backoff as the browser
//   npm run keeper -- --dry-run        read and plan only, send nothing
//   npm run keeper -- --side deposit   one batcher only (deposit or redeem)
//   npm run keeper -- --no-manage      skip the pool manager's steps
//
// Environment (or website/.env.local, of which only these keys are read):
//   KEEPER_PRIVATE_KEY      the key that signs (falls back to VITE_KEEPER_PRIVATE_KEY)
//   SEPOLIA_RPC_URL         one RPC or a comma-separated list (falls back to VITE_SEPOLIA_RPC_URL, then public RPCs)
//   VITE_DEPOSIT_BATCHER_ADDRESS, VITE_REDEEM_BATCHER_ADDRESS   override src/config/deployment.json, as in the app
//
// Exit code: 0 when the tick read the chain and nothing failed, 1 otherwise.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, parseEnv } from "node:util";

import { node } from "@zama-fhe/sdk/node";
import { createPublicClient, createWalletClient, fallback, getAddress, http, isAddress, isHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import { createKeeper, type KeeperAddresses, type KeeperLogger, type Side } from "../src/keeper/index.ts";
import { createPublicDecrypt } from "../src/keeper/zama.ts";

const website = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_RPCS = [
  "https://ethereum-sepolia-rpc.publicnode.com",
  "https://sepolia.gateway.tenderly.co",
  "https://1rpc.io/sepolia",
];
const ENV_KEYS = [
  "KEEPER_PRIVATE_KEY",
  "VITE_KEEPER_PRIVATE_KEY",
  "SEPOLIA_RPC_URL",
  "VITE_SEPOLIA_RPC_URL",
  "VITE_DEPOSIT_BATCHER_ADDRESS",
  "VITE_REDEEM_BATCHER_ADDRESS",
];

const { values: flags } = parseArgs({
  options: {
    loop: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    side: { type: "string" },
    "no-manage": { type: "boolean", default: false },
  },
});

/** process.env, completed from website/.env.local with the keeper's keys only (the file holds other keys too) */
function env(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  const file = join(website, ".env.local");
  const local = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  for (const key of ENV_KEYS) out[key] = process.env[key] || local[key] || undefined;
  return out;
}

const vars = env();
const privateKey = (vars.KEEPER_PRIVATE_KEY ?? vars.VITE_KEEPER_PRIVATE_KEY)?.trim();
if (!privateKey || !isHex(privateKey) || privateKey.length !== 66) {
  console.error("Set KEEPER_PRIVATE_KEY (or VITE_KEEPER_PRIVATE_KEY in website/.env.local) to a 32-byte hex key.");
  process.exit(1);
}
const rpcUrls = [
  ...new Set([...(vars.SEPOLIA_RPC_URL ?? vars.VITE_SEPOLIA_RPC_URL ?? "").split(",").map((u) => u.trim()).filter(Boolean), ...PUBLIC_RPCS]),
];

const recorded = JSON.parse(readFileSync(join(website, "src/config/deployment.json"), "utf8"));
const pick = (override: string | undefined, fallbackValue: string | null) => {
  const value = override || fallbackValue;
  if (!value || !isAddress(value)) throw new Error(`Missing or invalid address: ${value}`);
  return getAddress(value);
};
const addresses: KeeperAddresses = {
  poolId: BigInt(recorded.poolId),
  shareClassId: recorded.shareClassId as Hex,
  assetId: BigInt(recorded.assetId),
  centrifugeId: recorded.centrifugeId,
  vault: getAddress(recorded.vault),
  hub: getAddress(recorded.hub),
  hubRegistry: getAddress(recorded.hubRegistry),
  batchRequestManager: getAddress(recorded.batchRequestManager),
  shareClassManager: getAddress(recorded.shareClassManager),
  depositBatcher: pick(vars.VITE_DEPOSIT_BATCHER_ADDRESS, recorded.depositBatcher),
  redeemBatcher: pick(vars.VITE_REDEEM_BATCHER_ADDRESS, recorded.redeemBatcher),
};

const sides: Side[] =
  flags.side === undefined ? ["deposit", "redeem"] : flags.side === "deposit" || flags.side === "redeem" ? [flags.side] : [];
if (sides.length === 0) {
  console.error(`--side takes deposit or redeem, not ${flags.side}`);
  process.exit(1);
}

const transport = fallback(rpcUrls.map((url) => http(url, { retryCount: 2, timeout: 20_000 })));
const account = privateKeyToAccount(privateKey);
const publicClient = createPublicClient({ chain: sepolia, transport });
const walletClient = createWalletClient({ account, chain: sepolia, transport });
const { sdk, publicDecrypt } = createPublicDecrypt({ publicClient, rpcUrl: rpcUrls[0], relayer: node() });

const stamp = () => new Date().toISOString();
const line = (level: string) => (message: string, data?: Record<string, unknown>) =>
  (level === "error" ? console.error : console.log)(`${stamp()} ${level.padEnd(5)} ${message}${data && level === "debug" ? ` ${JSON.stringify(data)}` : ""}`);
const logger: KeeperLogger = {
  debug: process.env.KEEPER_DEBUG ? line("debug") : () => {},
  info: line("info"),
  warn: line("warn"),
  error: line("error"),
};

const keeper = createKeeper({
  publicClient,
  walletClient,
  addresses,
  publicDecrypt,
  logger,
  sides,
  manage: !flags["no-manage"],
  dryRun: flags["dry-run"],
});

logger.info(`Keeper ${account.address} on ${sides.join(" + ")}${flags["dry-run"] ? " (dry run)" : ""}`);

if (flags.loop) {
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());
  await keeper.run(stop.signal);
  sdk.dispose();
} else {
  const result = await keeper.tick();
  const status = keeper.status();
  for (const side of sides) {
    const s = status.sides[side];
    logger.info(
      `${side}: batch #${s.batchId ?? "?"} ${s.stage?.kind ?? "unknown"}` +
        (s.next ? `, next: ${s.next}` : "") +
        (s.waitingFor ? `, waiting for ${s.waitingFor}` : ""),
    );
  }
  logger.info(
    `Tick done: ${result.sent.length} sent, ${result.skipped.length} skipped` +
      (status.balanceWei !== undefined ? `, balance ${(Number(status.balanceWei) / 1e18).toFixed(4)} ETH` : "") +
      (status.isManager !== undefined ? `, manager: ${status.isManager}` : ""),
  );
  for (const tx of result.sent) logger.info(`  ${tx.side} #${tx.batchId} ${tx.step}: ${tx.txHash} (${tx.status})`);
  sdk.dispose();
  process.exit(result.error ? 1 : 0);
}
