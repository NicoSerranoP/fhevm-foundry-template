import { encodeFunctionData, formatEther, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { batcherAbi } from "../abi/generated";
import { demoPublicClient, sendSigned, walletFor } from "./clients";
import { FUND_CAP, FUND_FLOOR, FUNDER_KEY, GAS_BUDGET, SWEEP_MIN } from "./config";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The demo faucet: VITE_DEMO_PRIVATE_KEY's address, which funds each throwaway account and takes back what is left */
export const funderAddress: Address | undefined = FUNDER_KEY ? privateKeyToAccount(FUNDER_KEY).address : undefined;

export interface FundingQuote {
  ok: boolean;
  /** What the throwaway account gets, in wei */
  amount: bigint;
  maxFeePerGas: bigint;
  funderBalance?: bigint;
  /** Why the demo cannot start now */
  reason?: string;
}

/** What funding a run costs at today's fees, and whether the faucet can pay it */
export async function quoteFunding(): Promise<FundingQuote> {
  if (!funderAddress) return { ok: false, amount: 0n, maxFeePerGas: 0n, reason: "This build has no demo faucet key." };
  const [fees, funderBalance] = await Promise.all([
    demoPublicClient.estimateFeesPerGas(),
    demoPublicClient.getBalance({ address: funderAddress }),
  ]);
  const maxFeePerGas = fees.maxFeePerGas;
  const need = GAS_BUDGET * maxFeePerGas * 2n;
  const amount = need < FUND_FLOOR ? FUND_FLOOR : need;
  if (need > FUND_CAP) {
    const gwei = Number(maxFeePerGas) / 1e9;
    return {
      ok: false,
      amount,
      maxFeePerGas,
      funderBalance,
      reason: `Sepolia gas is unusually expensive right now (${gwei.toFixed(2)} gwei). Try again once it drops.`,
    };
  }
  if (funderBalance < amount + 21_000n * maxFeePerGas * 2n) {
    return {
      ok: false,
      amount,
      maxFeePerGas,
      funderBalance,
      reason: `The demo faucet (${funderAddress}) is out of Sepolia ETH: it holds ${formatEther(funderBalance)} ETH.`,
    };
  }
  return { ok: true, amount, maxFeePerGas, funderBalance };
}

/**
 * Sends `amount` wei from the demo faucet to `to`. Visitors starting at once race on the faucet's nonce: a send
 * that loses it is retried on a fresh nonce.
 */
export async function fundAccount(to: Address, amount: bigint, onHash: (hash: Hex) => void): Promise<Hex> {
  if (!FUNDER_KEY) throw new Error("This build has no demo faucet key.");
  const funder = walletFor(FUNDER_KEY);
  for (let attempt = 1; ; attempt++) {
    try {
      const hash = await sendSigned(funder, { to, value: amount }, onHash);
      const receipt = await demoPublicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
      if (receipt.status !== "success") throw new Error("The funding transaction reverted.");
      return hash;
    } catch (error) {
      const message = String((error as Error)?.message ?? error);
      if (attempt < 5 && /nonce too low|replacement transaction underpriced|underpriced|nonce/i.test(message)) {
        await sleep(1000 + Math.random() * 2000);
        continue;
      }
      throw error;
    }
  }
}

/** Sends what the throwaway account has left, less the fee, back to the demo faucet; undefined when it is dust */
export async function sweepBack(key: Hex, onHash?: (hash: Hex) => void): Promise<Hex | undefined> {
  if (!funderAddress) return undefined;
  const wallet = walletFor(key);
  const [balance, fees] = await Promise.all([
    demoPublicClient.getBalance({ address: wallet.account.address }),
    demoPublicClient.estimateFeesPerGas(),
  ]);
  const maxFeePerGas = fees.maxFeePerGas * 2n;
  const maxPriorityFeePerGas = fees.maxPriorityFeePerGas < maxFeePerGas ? fees.maxPriorityFeePerGas : maxFeePerGas;
  const value = balance - 21_000n * maxFeePerGas;
  if (value < SWEEP_MIN) return undefined;
  const hash = await sendSigned(wallet, { to: funderAddress, value, gas: 21_000n, maxFeePerGas, maxPriorityFeePerGas });
  onHash?.(hash);
  await demoPublicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  return hash;
}

/**
 * Takes the throwaway account's deposit back from an open or cancelled batch, signing with its key directly: it
 * runs when the visitor ends the demo, possibly while their own wallet is the app's current account.
 */
export async function quitDirect(key: Hex, batcher: Address, batchId: bigint): Promise<Hex> {
  const wallet = walletFor(key);
  const data = encodeFunctionData({ abi: batcherAbi, functionName: "quit", args: [batchId] });
  await demoPublicClient.call({ account: wallet.account.address, to: batcher, data });
  const gas = await demoPublicClient.estimateGas({ account: wallet.account.address, to: batcher, data });
  const hash = await sendSigned(wallet, { to: batcher, data, gas: (gas * 125n) / 100n });
  await demoPublicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  return hash;
}
