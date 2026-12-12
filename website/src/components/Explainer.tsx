import { confidentialVault, pool } from "../config/deployment";
import { AddressLink, LockIcon } from "./ui";

export function HowItWorks() {
  return (
    <section className="card how-it-works" aria-label="How it works">
      <div className="card-head">
        <div>
          <h3 className="card-title">How the confidential vault works</h3>
          <p>
            Your amount stays hidden. The Centrifuge pool only sees one combined request per batch.
          </p>
        </div>
      </div>
      <div className="steps flow-steps">
        <div className="step flow-step">
          <h4>Go private</h4>
          <span>Move USDC into a hidden balance.</span>
        </div>
        <div className="step flow-step">
          <h4>Join a batch</h4>
          <span>Your hidden amount pools with other investors’.</span>
        </div>
        <div className="step flow-step">
          <h4>The pool approves the total</h4>
          <span>Only the batch total is shown to the pool manager.</span>
        </div>
        <div className="step flow-step">
          <h4>Claim</h4>
          <span>Receive your shares or USDC, still hidden.</span>
        </div>
      </div>
      <div className="split">
        <div className="panel">
          <strong className="small row" style={{ gap: 6 }}>
            <LockIcon size={13} /> Encrypted
          </strong>
          <ul>
            <li>Each investor’s amount</li>
            <li>Balances and shares</li>
            <li>What each investor receives</li>
          </ul>
        </div>
        <div className="panel">
          <strong className="small">Public</strong>
          <ul>
            <li>Who joins, and when</li>
            <li>Each batch’s total and rate</li>
            <li>Amounts moved in or out of the private balance</li>
          </ul>
        </div>
      </div>
    </section>
  );
}

export function SetupNotice() {
  return (
    <section className="card" aria-label="Setup">
      <h3 className="card-title">The confidential vault isn't deployed yet</h3>
      <p className="muted small" style={{ margin: "6px 0 14px" }}>
        The Centrifuge pool is live on Sepolia (its share price is above). Deploy the Zama adapter over it, then point the app at it:
      </p>
      <pre className="panel mono small" style={{ margin: 0, overflowX: "auto" }}>
        {`script/sepolia/forge.sh script/sepolia/ConfidentialVault.s.sol:ConfidentialVault \\
    --sig 'deploy(address)' <owner>   # MIN_BATCH_AGE, CALLBACK_DEADLINE from .env
cd website && npm run sync && npm run dev`}
      </pre>
      <p className="hint" style={{ marginTop: 10 }}>
        Or set VITE_CUSDC_ADDRESS, VITE_CSHARE_ADDRESS, VITE_DEPOSIT_BATCHER_ADDRESS and VITE_REDEEM_BATCHER_ADDRESS
        in website/.env.local.
      </p>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <div className="addresses">
        {confidentialVault && (
          <>
            <AddressLink label="cUSDC" address={confidentialVault.cUSDC} />
            <AddressLink label="cTSHARE" address={confidentialVault.cShare} />
            <AddressLink label="Deposit batcher" address={confidentialVault.depositBatcher} />
            <AddressLink label="Withdrawal batcher" address={confidentialVault.redeemBatcher} />
          </>
        )}
        <AddressLink label="Centrifuge vault" address={pool.vault} />
        <AddressLink label="USDC" address={pool.usdc} />
        <AddressLink label="Share token" address={pool.shareToken} />
      </div>
    </footer>
  );
}
