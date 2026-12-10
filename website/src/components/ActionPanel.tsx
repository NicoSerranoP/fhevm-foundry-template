import { useState } from "react";

import { sideConfig, type ConfidentialVault } from "../config/deployment";
import type { ConfidentialBalances } from "../hooks/useBalances";
import type { BatcherState } from "../hooks/useBatcher";
import type { usePool } from "../hooks/usePool";
import { JoinPanel } from "./JoinPanel";
import { WalletPanel } from "./WalletPanel";

type Tab = "deposit" | "redeem" | "wallet";

const TABS: { id: Tab; label: string }[] = [
  { id: "deposit", label: "Deposit" },
  { id: "redeem", label: "Redeem" },
  { id: "wallet", label: "Shield" },
];

const SUBTITLES: Record<Tab, string> = {
  deposit: "Invest USDC in the Centrifuge pool without revealing your amount.",
  redeem: "Redeem your pool shares for USDC, yield included, without revealing your amount.",
  wallet: "Move USDC in and out of its confidential form, cUSDC.",
};

export function ActionPanel({
  vault,
  deposit,
  redeem,
  balances,
  pool,
}: {
  vault: ConfidentialVault;
  deposit: BatcherState;
  redeem: BatcherState;
  balances: ConfidentialBalances;
  pool: ReturnType<typeof usePool>;
}) {
  const [tab, setTab] = useState<Tab>("deposit");
  return (
    <section className="card sticky" aria-label="Invest">
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            className="tab"
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <p className="muted small" style={{ marginBottom: 16 }}>
        {SUBTITLES[tab]}
      </p>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "deposit" && (
          <JoinPanel key="deposit" cfg={sideConfig(vault, "deposit")} batcher={deposit} balances={balances} pool={pool} />
        )}
        {tab === "redeem" && (
          <JoinPanel key="redeem" cfg={sideConfig(vault, "redeem")} batcher={redeem} balances={balances} pool={pool} />
        )}
        {tab === "wallet" && <WalletPanel vault={vault} balances={balances} pool={pool} />}
      </div>
    </section>
  );
}
