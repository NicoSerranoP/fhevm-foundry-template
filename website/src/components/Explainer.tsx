import { confidentialVault, pool } from "../config/deployment";
import { AddressLink, LockIcon } from "./ui";

export function HowItWorks() {
  return (
    <section className="card" aria-label="How it works">
      <div className="card-head">
        <div>
          <h3 className="card-title">How the confidential vault works</h3>
          <p>
            A Zama adapter sits between you and an unmodified Centrifuge RWA vault. To the vault it is a single
            investor; inside, every position is encrypted with FHE.
          </p>
        </div>
      </div>
      <div className="steps">
        <div className="step">
          <h4>Shield</h4>
          <span>USDC becomes cUSDC, an ERC-7984 token whose balances are encrypted on chain.</span>
        </div>
        <div className="step">
          <h4>Join a batch</h4>
          <span>
            Your browser encrypts the amount and sends it to the batch. The batch total grows under encryption.
          </span>
        </div>
        <div className="step">
          <h4>The vault settles</h4>
          <span>
            Only the total is decrypted and requested from the ERC-7540 vault. The pool manager approves it
            asynchronously.
          </span>
        </div>
        <div className="step">
          <h4>Claim</h4>
          <span>Each participant claims their share at the batch's exchange rate, still encrypted.</span>
        </div>
      </div>
      <div className="split">
        <div className="panel">
          <strong className="small row" style={{ gap: 6 }}>
            <LockIcon size={13} /> Encrypted
          </strong>
          <ul>
            <li>How much each person deposits or redeems</li>
            <li>Every cUSDC and cTSHARE balance</li>
            <li>Each claim</li>
          </ul>
        </div>
        <div className="panel">
          <strong className="small">Public</strong>
          <ul>
            <li>Who joins a batch, and when</li>
            <li>Each batch's total and exchange rate</li>
            <li>Shield and unshield amounts</li>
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
    --sig 'deploy(address,uint256,uint256)' <owner> <minBatchAge> <callbackDeadline>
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
            <AddressLink label="Redeem batcher" address={confidentialVault.redeemBatcher} />
          </>
        )}
        <AddressLink label="Centrifuge vault" address={pool.vault} />
        <AddressLink label="USDC" address={pool.usdc} />
        <AddressLink label="Share token" address={pool.shareToken} />
      </div>
      <p>
        Sepolia testnet. Encryption and decryption by the Zama Protocol (FHEVM); the RWA vault is a replica of the
        Centrifuge protocol, unmodified. Test tokens only.
      </p>
    </footer>
  );
}
