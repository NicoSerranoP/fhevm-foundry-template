import { getAddress, isAddress, type Address, type Hex } from "viem";

import recorded from "./deployment.json";

/**
 * Every address the app talks to. The Centrifuge pool comes from the fork's deployment record and the
 * confidential vault from this project's (`npm run sync` copies both into deployment.json); a VITE_* variable
 * overrides the record, e.g. to point the app at a fresh deployment without re-syncing.
 */
const env = import.meta.env;

function address(override: string | undefined, fallback: string | null): Address | undefined {
  const value = override || fallback;
  return value && isAddress(value) ? getAddress(value) : undefined;
}

const cUSDC = address(env.VITE_CUSDC_ADDRESS, recorded.cUSDC);
const cShare = address(env.VITE_CSHARE_ADDRESS, recorded.cShare);
const depositBatcher = address(env.VITE_DEPOSIT_BATCHER_ADDRESS, recorded.depositBatcher);
const redeemBatcher = address(env.VITE_REDEEM_BATCHER_ADDRESS, recorded.redeemBatcher);
const deployBlock = env.VITE_DEPLOY_BLOCK || recorded.deployBlock;

export const pool = {
  chainId: recorded.chainId,
  centrifugeId: recorded.centrifugeId,
  poolId: BigInt(recorded.poolId),
  shareClassId: recorded.shareClassId as Hex,
  assetId: BigInt(recorded.assetId),
  usdc: getAddress(recorded.usdc),
  vault: getAddress(recorded.vault),
  shareToken: getAddress(recorded.shareToken),
  manager: getAddress(recorded.poolManager),
  hub: getAddress(recorded.hub),
  hubRegistry: getAddress(recorded.hubRegistry),
  batchRequestManager: getAddress(recorded.batchRequestManager),
  shareClassManager: getAddress(recorded.shareClassManager),
} as const;

/** The confidential vault, or undefined until it is deployed and synced */
export const confidentialVault =
  cUSDC && cShare && depositBatcher && redeemBatcher
    ? {
        cUSDC,
        cShare,
        depositBatcher,
        redeemBatcher,
        /** Where to start reading the batchers' events */
        deployBlock: deployBlock ? BigInt(deployBlock) : undefined,
      }
    : undefined;

export type ConfidentialVault = NonNullable<typeof confidentialVault>;

/** USDC, cUSDC and cShare all count in 6 decimals; the Centrifuge share token in 18 */
export const TOKEN_DECIMALS = 6;
export const SHARE_DECIMALS = 18;
/** One cShare unit wraps this many share-token units */
export const SHARE_RATE = 10n ** 12n;
/** Batch exchange rates are fixed-point with 9 decimals (VaultBatcher.exchangeRateDecimals) */
export const EXCHANGE_RATE_DECIMALS = 9;
/** What PoolManager.s.sol sends to pay Centrifuge's same-chain message gas; the hub refunds what it doesn't use */
export const CENTRIFUGE_GAS_VALUE = 4_000_000n;

export const SYMBOLS = {
  usdc: "USDC",
  cUSDC: "cUSDC",
  share: "TSHARE",
  cShare: "cTSHARE",
} as const;

export const EXPLORER = "https://sepolia.etherscan.io";

export type Side = "deposit" | "redeem";

export interface SideConfig {
  side: Side;
  batcher: Address;
  /** The confidential token users join with, and the one they claim */
  fromToken: Address;
  toToken: Address;
  fromSymbol: string;
  toSymbol: string;
  title: string;
}

export function sideConfig(vault: ConfidentialVault, side: Side): SideConfig {
  return side === "deposit"
    ? {
        side,
        batcher: vault.depositBatcher,
        fromToken: vault.cUSDC,
        toToken: vault.cShare,
        fromSymbol: SYMBOLS.cUSDC,
        toSymbol: SYMBOLS.cShare,
        title: "Deposit",
      }
    : {
        side,
        batcher: vault.redeemBatcher,
        fromToken: vault.cShare,
        toToken: vault.cUSDC,
        fromSymbol: SYMBOLS.cShare,
        toSymbol: SYMBOLS.cUSDC,
        title: "Withdraw",
      };
}
