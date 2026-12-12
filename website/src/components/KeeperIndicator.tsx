import { useState } from "react";

import { pokeKeeper, STEP_LABEL, type KeeperStatus, type SideStatus } from "../keeper/browser";
import { explorerTx, shortHash } from "../lib/format";

const PHASE: Record<string, string> = {
  decrypting: "decrypting the total",
  simulating: "checking",
  sending: "sending",
  confirming: "confirming",
};

function headline(status: KeeperStatus): { text: string; tone: "ok" | "busy" | "warn" | "muted" } {
  switch (status.state) {
    case "disabled":
      return { text: "Keeper off", tone: "muted" };
    case "starting":
      return { text: "Keeper starting…", tone: "muted" };
    case "error":
      return { text: "Keeper stopped", tone: "warn" };
    default: {
      const where = status.state === "standby" ? " (other tab)" : "";
      if (status.action) {
        const a = status.action;
        return { text: `Keeper: ${STEP_LABEL[a.step]}, ${a.side} #${a.batchId}${where}`, tone: "busy" };
      }
      return { text: `Keeper watching${where}`, tone: "ok" };
    }
  }
}

function SideLine({ side }: { side: SideStatus }) {
  if (side.batchId === undefined) return null;
  const doing = side.next ? STEP_LABEL[side.next] : side.waitingFor ? `waiting for ${side.waitingFor}` : side.stage?.kind;
  return (
    <div className="keeper-side">
      <span className="keeper-side-name">
        {side.side === "deposit" ? "Deposit" : "Withdraw"} #{String(side.batchId)}
      </span>
      <span className="muted">{doing}</span>
    </div>
  );
}

/**
 * The in-browser keeper's state, in a corner: what it is doing, and on click, where each batcher stands and the
 * keeper's latest transactions. Shows nothing when no keeper key is configured.
 */
export function KeeperIndicator({ status }: { status: KeeperStatus }) {
  const [open, setOpen] = useState(false);
  if (status.state === "disabled" && status.disabledReason === "no-key") return null;
  const { text, tone } = headline(status);
  const recent = status.history.slice(-4).reverse();
  const balance = status.balanceWei !== undefined ? (Number(status.balanceWei) / 1e18).toFixed(4) : undefined;

  return (
    <div className="keeper">
      {open && (
        <div className="keeper-panel" role="dialog" aria-label="Keeper">
          <p className="small">
            Any open page runs this keeper: it pushes every batch step nobody else did, the pool manager's
            included, with a demo key.
          </p>
          {status.state === "disabled" ? (
            <p className="small muted">
              {status.disabledReason === "opted-out" ? "Turned off by ?keeper=0 in the address." : `Not running (${status.disabledReason}).`}
            </p>
          ) : (
            <>
              <SideLine side={status.sides.deposit} />
              <SideLine side={status.sides.redeem} />
              {status.action && <p className="small muted">Now: {PHASE[status.action.phase] ?? status.action.phase}…</p>}
              {recent.length > 0 && (
                <div className="keeper-txs">
                  {recent.map((tx) => (
                    <a key={tx.txHash} href={explorerTx(tx.txHash)} target="_blank" rel="noreferrer" className="small">
                      {tx.side} #{String(tx.batchId)} {tx.step} · {shortHash(tx.txHash)}
                      {tx.status === "reverted" ? " (reverted)" : ""} ↗
                    </a>
                  ))}
                </div>
              )}
              {status.lastError && <p className="small keeper-error">{status.lastError.message}</p>}
              <div className="keeper-foot small muted">
                <span>{balance !== undefined && `${balance} ETH for gas`}</span>
                {status.state === "running" && (
                  <button className="chip" onClick={pokeKeeper}>
                    Check now
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
      <button
        className={`chip keeper-chip keeper-${tone}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title="The demo's keeper: it runs the batch pipeline from this page"
      >
        {tone === "busy" ? <span className="spinner" /> : <span className="dot" />}
        <span className="keeper-text">{text}</span>
      </button>
    </div>
  );
}
