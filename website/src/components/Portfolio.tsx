import { formatEther } from "viem";
import { useAccount } from "wagmi";

import { SYMBOLS } from "../config/deployment";
import type { ConfidentialBalances } from "../hooks/useBalances";
import type { usePool } from "../hooks/usePool";
import { formatAmount, formatTime, formatUsd, shareValue } from "../lib/format";
import { EncryptedValue } from "./EncryptedValue";
import { LockIcon } from "./ui";

export function Portfolio({ balances, pool }: { balances: ConfidentialBalances; pool: ReturnType<typeof usePool> }) {
  const { isConnected } = useAccount();
  const { cUSDC, cShare, locked } = balances;
  const price = pool.pricePerShare;
  const shareUsd = cShare.value !== undefined && price !== undefined ? shareValue(cShare.value, price) : undefined;

  return (
    <section className="stats" aria-label="Your balances" data-demo-anchor="portfolio">
      <div className="stat">
        <span className="stat-label">Public USDC</span>
        <span className="stat-value">
          {pool.usdcBalance !== undefined ? (
            <span className="num">{formatAmount(pool.usdcBalance)} <span className="muted">USDC</span></span>
          ) : "—"}
        </span>
        <span className="stat-sub">
          {pool.ethBalance !== undefined
            ? `${formatAmount(pool.ethBalance, 18, 4)} ETH for gas${Number(formatEther(pool.ethBalance)) < 0.005 ? " · low" : ""}`
            : "Visible to everyone"}
        </span>
      </div>
      <div className="stat stat-confidential">
        <span className="stat-label">
          <LockIcon size={13} /> Confidential USDC
        </span>
        <span className="stat-value">
          {isConnected ? <EncryptedValue {...cUSDC} locked={locked} symbol={SYMBOLS.cUSDC} /> : "—"}
        </span>
        <span className="stat-sub">
          {cUSDC.value !== undefined && !locked ? `≈ ${formatUsd(cUSDC.value)} · ready to deposit` : "Encrypted USDC, ready to deposit"}
        </span>
      </div>

      <div className="stat stat-confidential">
        <span className="stat-label">
          <LockIcon size={13} /> Private cTSHARE
        </span>
        <span className="stat-value">
          {isConnected ? <EncryptedValue {...cShare} locked={locked} symbol={SYMBOLS.cShare} /> : "—"}
        </span>
        <span className="stat-sub">
          {shareUsd !== undefined && !locked ? `≈ ${formatUsd(shareUsd)} at today's share price` : "Centrifuge shares, encrypted"}
        </span>
      </div>

    </section>
  );
}

export function PoolOverview({ pool }: { pool: ReturnType<typeof usePool> }) {
  return (
    <div className="pool-overview" aria-label="Centrifuge pool overview">
      <div className="stat">
        <span className="stat-label">Pool share price</span>
        <span className="stat-value">
          {pool.pricePerShare !== undefined ? (
            <span className="num">
              {formatUsd(pool.pricePerShare)} <span className="muted">/ {SYMBOLS.share}</span>
            </span>
          ) : "—"}
        </span>
        <span className="stat-sub">
          {pool.priceLastUpdated ? `Updated ${formatTime(Number(pool.priceLastUpdated))}` : "Centrifuge pool"}
        </span>
      </div>
      <div className="stat">
        <span className="stat-label">Liquidity · USDC in pool</span>
        <span className="stat-value">
          {pool.usdcInPool !== undefined ? <span className="num">{formatAmount(pool.usdcInPool)} <span className="muted">USDC</span></span> : "—"}
        </span>
        <span className="stat-sub">Current USDC balance of the Centrifuge vault</span>
      </div>
    </div>
  );
}
