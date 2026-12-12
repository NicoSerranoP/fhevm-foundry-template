import { confidentialVault, pool } from "../config/deployment";
import { AddressLink, LockIcon } from "./ui";

export function HowItWorks() {
  return (
    <section className="card how-it-works" aria-label="How it works">
      <div className="card-head">
        <div>
          <h3 className="card-title">How the confidential vault works</h3>
          <p>
            Your USDC amount and private balance stay encrypted while the Centrifuge pool processes one combined
            request for each batch. Batch membership, timing, and totals remain public.
          </p>
        </div>
      </div>
      <div className="steps flow-steps">
        <div className="step flow-step">
          <h4>Move USDC into your private balance</h4>
          <span>Your USDC balance becomes encrypted. The amount moved from your wallet is public.</span>
        </div>
        <div className="step flow-step">
          <h4>Join a shared batch</h4>
          <span>Your encrypted deposit or withdrawal joins other investors’ requests.</span>
        </div>
        <div className="step flow-step">
          <h4>Centrifuge processes the total</h4>
          <span>The batch total is revealed to the pool manager, who reviews and processes it.</span>
        </div>
        <div className="step flow-step">
          <h4>Claim privately</h4>
          <span>Claim cTSHARE or cUSDC. Your resulting balance stays encrypted.</span>
        </div>
      </div>
      <div className="split">
        <div className="panel">
          <strong className="small row" style={{ gap: 6 }}>
            <LockIcon size={13} /> Encrypted
          </strong>
          <ul>
            <li>Each person’s deposit or withdrawal amount</li>
            <li>Each investor’s vault balance and pool shares</li>
            <li>What each investor receives</li>
          </ul>
        </div>
        <div className="panel">
          <strong className="small">Public</strong>
          <ul>
            <li>Who joins a batch, and when</li>
            <li>Each batch's total and exchange rate</li>
            <li>Amounts moved between a public wallet and private balance</li>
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
