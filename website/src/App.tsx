import { sideConfig, confidentialVault, type ConfidentialVault } from "./config/deployment";
import { ActionPanel } from "./components/ActionPanel";
import { BatchCard } from "./components/BatchBoard";
import { Footer, HowItWorks, SetupNotice } from "./components/Explainer";
import { KeeperIndicator } from "./components/KeeperIndicator";
import { ManagerConsole } from "./components/ManagerConsole";
import { MyBatches } from "./components/MyBatches";
import { PoolOverview, Portfolio } from "./components/Portfolio";
import { AccountButton, PrivacyKeyChip } from "./components/Wallet";
import { useConfidentialBalances } from "./hooks/useBalances";
import { useBatcher } from "./hooks/useBatcher";
import { useIsPoolManager } from "./hooks/useManager";
import { usePool } from "./hooks/usePool";
import { DemoBadge } from "./demo/DemoBadge";
import { DemoButton } from "./demo/DemoButton";
import { DemoPanel } from "./demo/DemoPanel";
import { useKeeper } from "./keeper/browser";

function Header() {
  const baseUrl = import.meta.env.BASE_URL;

  return (
    <header className="header">
      <div className="header-inner">
        <div className="brand">
          <span className="brand-logos">
            <img className="brand-centrifuge" src={`${baseUrl}centrifuge.png`} alt="Centrifuge" />
            <span className="brand-powered">
              <span>Powered by</span>
              <img className="brand-zama" src={`${baseUrl}zama.svg`} alt="Zama" />
            </span>
          </span>
          <div>
            <div className="brand-name">Confidential Vault</div>
            <div className="brand-sub">Sepolia demo</div>
          </div>
        </div>
        <div className="header-actions">
          <DemoBadge />
          <PrivacyKeyChip />
          <AccountButton />
        </div>
      </div>
    </header>
  );
}

function Vault({ vault, pool }: { vault: ConfidentialVault; pool: ReturnType<typeof usePool> }) {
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
        </div>
      </div>
    </>
  );
}

function NoVault({ pool }: { pool: ReturnType<typeof usePool> }) {
  return (
    <div className="stack">
      <Portfolio balances={{ locked: true, cUSDC: { value: undefined, loading: false, failed: false }, cShare: { value: undefined, loading: false, failed: false } }} pool={pool} />
      <SetupNotice />
    </div>
  );
}

export default function App() {
  // The demo's keeper runs the batch pipeline from any open page (src/keeper/); `?keeper=0` turns it off
  const keeper = useKeeper();
  const pool = usePool();
  return (
    <>
      <Header />
      <main className="shell">
        <section className="hero">
          <div className="hero-copy">
            <h1>Invest in a Centrifuge pool while keeping your position private.</h1>
            <p>
              Deposit USDC, receive encrypted pool shares, and withdraw USDC when you’re ready. Each request joins a
              shared batch, so the pool sees a combined total instead of each investor’s amount. Batch totals and
              timing remain public.
            </p>
            <DemoButton />
          </div>
          <PoolOverview pool={pool} />
        </section>
        {confidentialVault ? <Vault vault={confidentialVault} pool={pool} /> : <NoVault pool={pool} />}
        <HowItWorks />
        <Footer />
      </main>
      <KeeperIndicator status={keeper} />
      <DemoPanel />
    </>
  );
}
