import { sideConfig, confidentialVault, type ConfidentialVault } from "./config/deployment";
import { ActionPanel } from "./components/ActionPanel";
import { BatchCard } from "./components/BatchBoard";
import { Footer, HowItWorks, SetupNotice } from "./components/Explainer";
import { ManagerConsole } from "./components/ManagerConsole";
import { MyBatches } from "./components/MyBatches";
import { Portfolio } from "./components/Portfolio";
import { ShieldIcon } from "./components/ui";
import { AccountButton, PrivacyKeyChip } from "./components/Wallet";
import { useConfidentialBalances } from "./hooks/useBalances";
import { useBatcher } from "./hooks/useBatcher";
import { useIsPoolManager } from "./hooks/useManager";
import { usePool } from "./hooks/usePool";

function Header() {
  return (
    <header className="header">
      <div className="header-inner">
        <div className="brand">
          <span className="brand-mark">
            <ShieldIcon size={18} />
          </span>
          <div>
            <div className="brand-name">Confidential RWA Vault</div>
            <div className="brand-sub">Zama FHE × Centrifuge · Sepolia</div>
          </div>
        </div>
        <div className="header-actions">
          <PrivacyKeyChip />
          <AccountButton />
        </div>
      </div>
    </header>
  );
}

function Vault({ vault }: { vault: ConfidentialVault }) {
  const pool = usePool();
  const balances = useConfidentialBalances();
  const deposit = useBatcher(sideConfig(vault, "deposit"));
  const redeem = useBatcher(sideConfig(vault, "redeem"));
  const isManager = useIsPoolManager();

  return (
    <>
      <Portfolio balances={balances} pool={pool} />
      <div className="grid-main">
        <ActionPanel vault={vault} deposit={deposit} redeem={redeem} balances={balances} pool={pool} />
        <div className="stack">
          <MyBatches deposit={deposit} redeem={redeem} />
          <div className="batch-grid">
            <BatchCard batcher={deposit} />
            <BatchCard batcher={redeem} />
          </div>
          {isManager && <ManagerConsole vault={vault} />}
          <HowItWorks />
        </div>
      </div>
    </>
  );
}

function NoVault() {
  const pool = usePool();
  return (
    <div className="stack">
      <Portfolio balances={{ locked: true, cUSDC: { value: undefined, loading: false, failed: false }, cShare: { value: undefined, loading: false, failed: false } }} pool={pool} />
      <SetupNotice />
      <HowItWorks />
    </div>
  );
}

export default function App() {
  return (
    <>
      <Header />
      <main className="shell">
        <section className="hero">
          <h1>Invest in real-world assets without putting your position on display.</h1>
          <p>
            Deposit into a Centrifuge RWA pool through a Zama confidential vault. Your amounts are encrypted
            end to end; the pool sees one investor, and only batch totals are ever revealed.
          </p>
        </section>
        {confidentialVault ? <Vault vault={confidentialVault} /> : <NoVault />}
        <Footer />
      </main>
    </>
  );
}
