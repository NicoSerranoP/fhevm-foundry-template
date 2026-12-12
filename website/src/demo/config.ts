import { isHex, parseEther, type Hex } from "viem";

/**
 * The demo walkthrough's knobs. The demo runs a deposit and a redemption for a throwaway account the browser
 * generates, funded with a little Sepolia ETH from VITE_DEMO_PRIVATE_KEY (which ships in the bundle: a throwaway
 * key holding test ETH only).
 */

/** What the demo deposits: 10 USDC (6 decimals), well above the batchers' 1 USDC minimum on both sides */
export const DEMO_AMOUNT = 10_000_000n;

/**
 * Gas for one whole run, investor steps plus the permissionless nudges the demo takes when no keeper does them.
 * Measured on this deployment: a join ≈3.0M, a dispatch ≈1.5M, each dispatchBatchCallback 1.2–1.7M, a claim ≈1.45M.
 */
export const GAS_BUDGET = 25_000_000n;
/** What the throwaway account gets: GAS_BUDGET × maxFeePerGas × 2, clamped to [FUND_FLOOR, FUND_CAP] */
export const FUND_FLOOR = parseEther("0.0005");
export const FUND_CAP = parseEther("0.005");
/** Leftover ETH below this stays in the throwaway account instead of being swept back */
export const SWEEP_MIN = parseEther("0.00005");

export const STORAGE_KEY = "zama-demo:v1";
export const CONNECTOR_ID = "zamaDemo";
export const CONNECTOR_TYPE = "demo";
/** One browser tab drives a demo at a time */
export const RUNNER_LOCK = "zama-demo-runner";

/** The demo faucet's key, or undefined when the app is built without one (the demo button is then hidden) */
export const FUNDER_KEY: Hex | undefined = (() => {
  const key = import.meta.env.VITE_DEMO_PRIVATE_KEY?.trim();
  return key && isHex(key) && key.length === 66 ? (key as Hex) : undefined;
})();

/**
 * How long a step may sit before the demo stops waiting on the keeper: it then pushes a permissionless step
 * itself, and warns about a pool manager step. `?demoStall=<seconds>` shortens both, for tests.
 */
export const STALL_MS = (() => {
  const param = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("demoStall");
  const seconds = param && /^\d+$/.test(param) ? Number(param) : undefined;
  return {
    permissionless: (seconds !== undefined ? Math.min(seconds, 60) : 60) * 1000,
    manager: (seconds ?? 300) * 1000,
  };
})();

/** Typical seconds per step, for the ETA (measured with the keeper: join to settled ≈ 96 s a side) */
export const TYPICAL_SECONDS: Record<string, number> = {
  "setup.account": 2,
  "setup.fund": 15,
  "setup.key": 5,
  "setup.mint": 15,
  "setup.shield": 35,
  join: 40,
  window: 0, // live, from the batcher
  dispatch: 15,
  decrypt: 30,
  approve: 15,
  fulfil: 15,
  deliver: 15,
  settle: 15,
  claim: 20,
  reveal: 15,
  "finish.unshield": 60,
  "finish.sweep": 15,
};
