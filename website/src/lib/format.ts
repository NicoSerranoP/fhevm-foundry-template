import { formatUnits, parseUnits, type Address, type Hex } from "viem";

import { EXCHANGE_RATE_DECIMALS, EXPLORER, TOKEN_DECIMALS } from "../config/deployment";

const numberFormat = (maxFraction: number) =>
  new Intl.NumberFormat("en-US", { minimumFractionDigits: 0, maximumFractionDigits: maxFraction });

/** `1234567890n` with 6 decimals -> "1,234.57" */
export function formatAmount(value: bigint, decimals = TOKEN_DECIMALS, maxFraction = 2): string {
  const exact = Number(formatUnits(value, decimals));
  if (value > 0n && exact < 10 ** -maxFraction) return `<${numberFormat(maxFraction).format(10 ** -maxFraction)}`;
  return numberFormat(maxFraction).format(exact);
}

/** A USD figure from a 6-decimal amount; the pool's asset is a USDC stand-in, so 1 unit is $1 */
export function formatUsd(value: bigint, decimals = TOKEN_DECIMALS): string {
  const exact = Number(formatUnits(value, decimals));
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(exact);
}

/** A 9-decimal batch exchange rate as a plain number, e.g. 1.1 */
export function formatRate(rate: bigint): string {
  return numberFormat(6).format(Number(formatUnits(rate, EXCHANGE_RATE_DECIMALS)));
}

/** A 9-decimal fraction as a percentage, e.g. 0.25e9 -> "25%" */
export function formatPercent(rate: bigint): string {
  return `${numberFormat(2).format(Number(formatUnits(rate, EXCHANGE_RATE_DECIMALS)) * 100)}%`;
}

/** Parses what the user typed; undefined while it is not a positive amount with at most `decimals` places */
export function parseAmount(input: string, decimals = TOKEN_DECIMALS): bigint | undefined {
  const clean = input.trim().replace(/,/g, "");
  if (!/^\d*\.?\d*$/.test(clean) || clean === "" || clean === ".") return undefined;
  const [, fraction = ""] = clean.split(".");
  if (fraction.length > decimals) return undefined;
  try {
    const value = parseUnits(clean, decimals);
    return value > 0n ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The exact amount, for an input field */
export function toInputValue(value: bigint, decimals = TOKEN_DECIMALS): string {
  return formatUnits(value, decimals);
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function shortHash(hash: string): string {
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

export const explorerAddress = (address: Address) => `${EXPLORER}/address/${address}`;
export const explorerTx = (hash: Hex) => `${EXPLORER}/tx/${hash}`;

/** cShare (6 decimals) valued at the pool's share price (USDC, 6 decimals, per whole share) */
export function shareValue(cShare: bigint, pricePerShare: bigint): bigint {
  return (cShare * pricePerShare) / 10n ** BigInt(TOKEN_DECIMALS);
}

/** "2h 05m", "4m 30s", "12s" */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${String(h).padStart(2, "0")}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

export function formatTime(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const ZERO_HANDLE: Hex = `0x${"0".repeat(64)}`;

/** An encrypted value's handle is all zeros until the contract first writes it */
export function isInitialized(handle: Hex | undefined): handle is Hex {
  return !!handle && BigInt(handle) !== 0n;
}
