import { useState } from "react";
import type { Hex } from "viem";

import { SYMBOLS } from "../config/deployment";
import { useNow } from "../hooks/useNow";
import { BatchState } from "../lib/batch";
import { STEP_LABEL } from "../keeper/browser";
import { explorerAddress, explorerTx, formatAmount, formatDuration, shortAddress, shortHash } from "../lib/format";
import { CheckIcon, Spinner } from "../components/ui";
import { DEMO_AMOUNT } from "./config";
import { useDemo, type DemoApi } from "./context";
import { KEEPER_STEP_FOR } from "./machine";
import { ACTOR_LABEL, copyFor, GROUPS, PRIVACY_LABEL } from "./narration";
import { splitStep, STEP_ORDER, stepIndex, type StepId } from "./steps";
import "./demo.css";

type Status = "done" | "acting" | "waiting" | "error" | "pending";

/** Scrolls to the part of the page a step is about, and makes it pulse */
function showMe(anchor: string) {
  const el = document.querySelector<HTMLElement>(`[data-demo-anchor="${anchor}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("demo-highlight");
  void el.offsetWidth;
  el.classList.add("demo-highlight");
  setTimeout(() => el.classList.remove("demo-highlight"), 2400);
}

/** Every transaction behind a step: the demo account's own, the keeper's, and what the chain's events show */
function linksFor(demo: DemoApi, step: StepId): Hex[] {
  const { session, snap } = demo;
  if (!session) return [];
  const hashes = new Set<Hex>(session.txs[step] ?? []);
  if (step === "setup.fund" && session.fundTx) hashes.add(session.fundTx);
  if (step === "finish.sweep" && session.sweepTx) hashes.add(session.sweepTx);
  const split = splitStep(step);
  if (split) {
    const record = session.sides[split.side];
    const onChain = snap.logs.links[split.side][split.step];
    if (onChain) hashes.add(onChain);
    if (split.step === "join" && record?.joinTx) hashes.add(record.joinTx);
    if (split.step === "claim" && record?.claimTx) hashes.add(record.claimTx);
    const keeperStep = KEEPER_STEP_FOR[split.side][split.step];
    if (record && keeperStep)
      for (const tx of snap.keeper.history)
        if (tx.side === split.side && tx.step === keeperStep && String(tx.batchId) === record.batchId && tx.status === "success")
          hashes.add(tx.txHash);
  }
  return [...hashes];
}

function stepStatus(demo: DemoApi, step: StepId): Status {
  const { session, derived } = demo;
  if (!session || !derived) return "pending";
  if (session.status === "done") return "done";
  const at = stepIndex(derived.step);
  const mine = stepIndex(step);
  if (mine < at) return "done";
  if (mine > at) return "pending";
  if (session.error && session.error.step === step) return "error";
  return derived.mode === "act" ? "acting" : "waiting";
}

function StepRow({ demo, step }: { demo: DemoApi; step: StepId }) {
  const copy = copyFor(step);
  const status = stepStatus(demo, step);
  const links = linksFor(demo, step);
  const { derived, activity, session, snap } = demo;
  const active = status === "acting" || status === "waiting" || status === "error";
  const sending = activity?.step === step && activity.sending;
  const privacy = PRIVACY_LABEL[copy.privacy];
  const split = splitStep(step);
  const keeperAction = snap.keeper.action;
  const keeperHere =
    active && split && keeperAction && keeperAction.side === split.side && keeperAction.step === KEEPER_STEP_FOR[split.side][split.step]
      ? keeperAction
      : undefined;
  const participants = split ? snap.sides[split.side].participants : undefined;

  return (
    <li className={`demo-step demo-${status}`} data-step-id={step} data-status={status} data-sending={sending ? "1" : undefined}>
      <span className="demo-dot" aria-hidden="true">
        {status === "done" ? <CheckIcon /> : status === "acting" || status === "waiting" ? <Spinner /> : null}
      </span>
      <div className="demo-step-main">
        <div className="demo-step-title">{copy.title}</div>
        <div className="demo-chips">
          <span className={`demo-actor demo-actor-${copy.actor}`}>{ACTOR_LABEL[copy.actor]}</span>
          <span className={`tag ${privacy.className}`}>{privacy.label}</span>
        </div>
        {active && (
          <div className="demo-step-body">
            <p>{copy.body}</p>
            {(split?.step === "window" || split?.step === "dispatch" || split?.step === "decrypt") && participants !== undefined && (
              <p className="small">
                {participants <= 1
                  ? "You are the only participant so far: if nobody else joins before dispatch, the revealed total equals your amount. Live deployments keep batches open longer to gather more people."
                  : `${participants} accounts are in this batch: only their sum will be revealed.`}
              </p>
            )}
            {(keeperHere || activity?.step === step || derived?.detail) && (
              <p className="demo-live">
                <Spinner />
                <span>
                  {keeperHere
                    ? `Keeper: ${STEP_LABEL[keeperHere.step]} (${keeperHere.phase})…`
                    : activity?.step === step
                      ? activity.label
                      : derived?.detail}
                </span>
                {keeperHere?.txHash && (
                  <a href={explorerTx(keeperHere.txHash)} target="_blank" rel="noreferrer">
                    tx ↗
                  </a>
                )}
              </p>
            )}
            {derived?.warning && <div className="notice notice-warn small">{derived.warning}</div>}
            {status === "error" && session?.error && <div className="notice notice-error small">{session.error.message}</div>}
          </div>
        )}
        {(active || status === "done") && copy.sees && (
          <details className="demo-sees">
            <summary>What the chain sees</summary>
            <dl>
              <dt>Public</dt>
              <dd>{copy.sees.public}</dd>
              <dt>Private</dt>
              <dd>{copy.sees.hidden}</dd>
            </dl>
          </details>
        )}
        {(links.length > 0 || (copy.anchor && (active || status === "done"))) && (
          <div className="demo-links">
            {links.map((hash) => (
              <a key={hash} href={explorerTx(hash)} target="_blank" rel="noreferrer" data-tx-step={step} className="mono">
                {shortHash(hash)} ↗
              </a>
            ))}
            {copy.anchor && (active || status === "done") && (
              <button className="demo-showme" onClick={() => showMe(copy.anchor!)}>
                Show me
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

function Intro({ demo }: { demo: DemoApi }) {
  const keeperOff = demo.snap.keeper.state === "disabled";
  return (
    <div className="demo-intro stack-sm">
      <p>
        Watch the whole pipeline run on Sepolia, about 7 to 10 minutes, with no wallet of your own. Your browser
        creates a throwaway account and:
      </p>
      <ol className="demo-intro-list">
        <li>moves {formatAmount(DEMO_AMOUNT)} test USDC into confidential cUSDC;</li>
        <li>deposits it into the Centrifuge pool with an <strong>encrypted amount</strong>;</li>
        <li>follows the batch through the Zama network, the keeper and the pool manager;</li>
        <li>claims the encrypted pool shares and withdraws USDC the same way;</li>
        <li>unshields the USDC and returns the unused test ETH.</li>
      </ol>
      <p className="hint">
        It costs you nothing: the demo faucet pays the gas
        {demo.quote ? ` (about ${(Number(demo.quote.amount) / 1e18).toFixed(4)} test ETH, mostly returned at the end)` : ""}. You
        can keep using the page meanwhile, and a reload picks the run back up.
      </p>
      {keeperOff && (
        <div className="notice notice-warn small">
          The keeper is off on this page{demo.snap.keeper.disabledReason === "opted-out" ? " (?keeper=0)" : ""}: no pool
          manager will approve the batch unless a keeper runs in another tab. The demo will take every permissionless
          step itself and wait at the approval.
        </div>
      )}
      {demo.quote && !demo.quote.ok && <div className="notice notice-warn small">{demo.quote.reason}</div>}
      {demo.startError && <div className="notice notice-error small">{demo.startError}</div>}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn btn-primary" disabled={demo.starting || (demo.quote && !demo.quote.ok)} onClick={() => void demo.start()} data-demo-start>
          {demo.starting && <span className="spinner" />}
          {demo.starting ? "Starting…" : "Start the demo"}
        </button>
        <button className="btn btn-ghost" onClick={() => { demo.closeIntro(); demo.setPanelOpen(false); }}>
          Not now
        </button>
      </div>
    </div>
  );
}

function Controls({ demo }: { demo: DemoApi }) {
  const [confirming, setConfirming] = useState(false);
  const { session, snap } = demo;
  if (!session) return null;
  const done = session.status === "done";
  // A deposit already dispatched to the vault cannot be taken back: say so before ending
  const atVault = (["deposit", "redeem"] as const).some((side) => {
    const record = session.sides[side];
    return !!record && !record.claimTx && !record.quitTx && snap.sides[side].batch?.state === BatchState.Dispatched;
  });
  return (
    <div className="row demo-controls" style={{ gap: 6 }}>
      {confirming && !done && (
        <span className="hint" style={{ flexBasis: "100%" }}>
          {atVault
            ? "The batch is already at the vault: its output stays with the throwaway account, which this browser then forgets. The test ETH comes back."
            : "A deposit still in an open batch comes back to the throwaway account, then the test ETH goes back to the faucet."}
        </span>
      )}
      {!done && session.status === "running" && (
        <button className="btn btn-secondary btn-sm" onClick={demo.pause} data-demo-pause>
          Pause
        </button>
      )}
      {!done && session.status === "paused" && (
        <button className="btn btn-primary btn-sm" onClick={demo.resume} data-demo-resume>
          {session.error ? "Retry" : "Resume"}
        </button>
      )}
      {confirming ? (
        <>
          <button className="btn btn-secondary btn-sm" disabled={demo.ending} onClick={() => void demo.end()} data-demo-end-confirm>
            {demo.ending && <span className="spinner" />}
            {demo.ending ? "Ending…" : done ? "Close the demo account" : "Yes, end it"}
          </button>
          {!demo.ending && (
            <button className="btn btn-ghost btn-sm" onClick={() => setConfirming(false)}>
              Keep going
            </button>
          )}
        </>
      ) : (
        <button className="btn btn-ghost btn-sm" onClick={() => setConfirming(true)} data-demo-end>
          {done ? "Close demo" : "End demo"}
        </button>
      )}
    </div>
  );
}

/** The docked walkthrough: every step of the run, who takes it, what the chain sees, and its transactions */
export function DemoPanel() {
  const demo = useDemo();
  const now = useNow(1000);
  if (!demo) return null;
  const { session, derived, eta, panelOpen, role, snap } = demo;

  const total = STEP_ORDER.length - 1;
  const doneCount = session?.status === "done" ? total : derived ? Math.max(0, stepIndex(derived.step)) : 0;
  const phase = !session ? (demo.intro ? "intro" : "idle") : role === "follower" ? "follower" : session.status;
  const elapsed = session ? Math.max(0, Math.floor(((session.doneAt ?? now * 1000) - session.createdAt) / 1000)) : 0;

  if (!panelOpen) {
    if (!session) return null;
    return (
      <button className="demo-pill chip" onClick={() => demo.setPanelOpen(true)} data-demo-phase={phase} data-demo-step={derived?.step}>
        {session.status === "running" ? <span className="spinner" /> : <span className="dot" />}
        Demo · {doneCount}/{total}
        {session.status === "done" ? " · done" : eta !== undefined ? ` · ~${formatDuration(eta)} left` : ""}
      </button>
    );
  }

  return (
    <aside
      className="demo-panel"
      aria-label="Live demo"
      data-demo-phase={phase}
      data-demo-step={derived?.step}
      data-demo-address={session?.address}
      data-demo-batch-deposit={session?.sides.deposit?.batchId}
      data-demo-batch-redeem={session?.sides.redeem?.batchId}
    >
      <header className="demo-head">
        <div>
          <div className="demo-kicker">Live demo · Sepolia</div>
          <h2 className="demo-title">A private deposit and withdrawal</h2>
        </div>
        <button className="icon-btn demo-close" aria-label="Hide the demo panel" onClick={() => demo.setPanelOpen(false)}>
          ×
        </button>
      </header>

      {!session ? (
        <Intro demo={demo} />
      ) : (
        <>
          <div className="demo-status stack-sm">
            <div className="progress" aria-hidden="true">
              <div style={{ width: `${(doneCount / total) * 100}%` }} />
            </div>
            <div className="row-between small">
              <span>
                {session.status === "done"
                  ? `Done in ${formatDuration(elapsed)}`
                  : `Step ${Math.min(doneCount + 1, total)} of ${total}${eta !== undefined ? ` · about ${formatDuration(eta)} left` : ""}`}
              </span>
              <span className="muted">{session.status !== "done" && `${formatDuration(elapsed)} elapsed`}</span>
            </div>
            <div className="small muted">
              Demo account{" "}
              <a href={explorerAddress(session.address)} target="_blank" rel="noreferrer" className="mono">
                {shortAddress(session.address)} ↗
              </a>
              {snap.ethBalance !== undefined && ` · ${(Number(snap.ethBalance) / 1e18).toFixed(5)} ETH`}
              {snap.cUSDC !== undefined && ` · ${formatAmount(snap.cUSDC)} ${SYMBOLS.cUSDC}`}
              {snap.cShare !== undefined && ` · ${formatAmount(snap.cShare)} ${SYMBOLS.cShare}`}
            </div>
            {role === "follower" && (
              <div className="notice small">This demo runs in another tab of this browser; this tab follows it.</div>
            )}
            {derived?.waitingOn === "wallet" && session.status === "running" && (
              <div className="notice notice-warn small stack-sm">
                <span>The app is showing {snap.demoConnectionExists ? "your own wallet" : "no demo account"}: the demo waits.</span>
                <button className="btn btn-secondary btn-sm" onClick={() => void demo.switchBack()} data-demo-switch-back>
                  Switch back to the demo account
                </button>
              </div>
            )}
            {session.status === "paused" && !session.error && <div className="notice small">Paused. Nothing is sent until you resume.</div>}
            {session.status === "done" && (
              <div className="notice notice-success small">
                Every individual amount stayed encrypted from end to end. Only the batch totals and exchange rates
                were ever public.
              </div>
            )}
            <div className="row-between">
              <Controls demo={demo} />
              {demo.hasOtherWallet && snap.connected && session.status !== "done" && (
                <button className="btn btn-ghost btn-sm" onClick={() => void demo.switchToWallet()}>
                  Use my wallet
                </button>
              )}
            </div>
          </div>

          <div className="demo-steps">
            {GROUPS.map((group) => (
              <section key={group.prefix} className="demo-group">
                <h3 className="demo-group-title">{group.title}</h3>
                <ol className="demo-list">
                  {STEP_ORDER.filter((s) => s.startsWith(group.prefix)).map((step) => (
                    <StepRow key={step} demo={demo} step={step} />
                  ))}
                </ol>
              </section>
            ))}
          </div>
        </>
      )}
    </aside>
  );
}
