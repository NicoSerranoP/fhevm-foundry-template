import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAccount, useConnect, useConnectors, useDisconnect, useSwitchChain, type Connector } from "wagmi";

import { chain } from "../config/wagmi";
import { useAction } from "../hooks/useAction";
import type { GateStep } from "../hooks/useGate";
import { usePrivacyKey } from "../hooks/usePrivacyKey";
import { explorerAddress, shortAddress } from "../lib/format";
import { ActionButton, ActionError, Avatar, Button, KeyIcon } from "./ui";

/**
 * Installed wallets: the ones announcing themselves (EIP-6963), or the generic injected one if none does. The demo
 * walkthrough's connector (src/demo/) is not a wallet the visitor picks.
 */
function useWallets(): readonly Connector[] {
  const connectors = useConnectors().filter((c) => c.type !== "demo");
  const announced = connectors.filter((c) => c.id !== "injected");
  return announced.length ? announced : connectors;
}

function useClickOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

function WalletList({ onPicked }: { onPicked: () => void }) {
  const wallets = useWallets();
  const { connect, isPending, variables } = useConnect();
  const hasProvider = typeof window !== "undefined" && "ethereum" in window;

  if (!wallets.length || (!hasProvider && wallets.every((w) => w.id === "injected"))) {
    return (
      <div className="stack-sm" style={{ padding: 8 }}>
        <p className="small muted">No browser wallet found. Install one, then reload this page.</p>
        <a className="btn btn-secondary btn-sm" href="https://metamask.io/download/" target="_blank" rel="noreferrer">
          Get MetaMask ↗
        </a>
      </div>
    );
  }
  return (
    <>
      <div className="menu-label">Connect a wallet</div>
      {wallets.map((w) => {
        const connecting = isPending && (variables?.connector as Connector | undefined)?.uid === w.uid;
        return (
          <button
            key={w.uid}
            className="menu-item"
            disabled={isPending}
            onClick={() => connect({ connector: w, chainId: chain.id }, { onSuccess: onPicked })}
          >
            {w.icon ? <img src={w.icon} alt="" /> : <span className="avatar" style={{ background: "var(--surface-3)" }} />}
            <span style={{ flex: 1 }}>{w.id === "injected" ? "Browser wallet" : w.name}</span>
            {connecting && <span className="spinner" />}
          </button>
        );
      })}
    </>
  );
}

/** A button that opens the wallet list; used in the header and wherever a connection is the next step */
export function ConnectWallet({ block, children = "Connect wallet" }: { block?: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(open, () => setOpen(false));
  return (
    <div className="menu-anchor" ref={ref} style={block ? { width: "100%" } : undefined}>
      <Button block={block} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {children}
      </Button>
      {open && (
        <div className="menu" style={block ? { left: 0, right: 0 } : undefined}>
          <WalletList onPicked={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

export function SwitchNetwork({ block }: { block?: boolean }) {
  const { switchChain, isPending } = useSwitchChain();
  return (
    <Button block={block} disabled={isPending} onClick={() => switchChain({ chainId: chain.id })}>
      {isPending && <span className="spinner" />}
      {isPending ? "Switching…" : `Switch to ${chain.name}`}
    </Button>
  );
}

/** The header's account chip: network warning, address, and a menu to copy, inspect or disconnect */
export function AccountButton() {
  const { address, chainId, isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useClickOutside(open, () => setOpen(false));

  if (!isConnected || !address) return <ConnectWallet />;
  if (chainId !== chain.id) return <SwitchNetwork />;

  return (
    <div className="menu-anchor" ref={ref}>
      <button className="chip" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Avatar address={address} />
        <span className="mono">{shortAddress(address)}</span>
      </button>
      {open && (
        <div className="menu">
          <div className="menu-label">Connected on {chain.name}</div>
          <button
            className="menu-item"
            onClick={async () => {
              await navigator.clipboard.writeText(address);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
          >
            {copied ? "Copied ✓" : "Copy address"}
          </button>
          <a className="menu-item" href={explorerAddress(address)} target="_blank" rel="noreferrer">
            View on Etherscan ↗
          </a>
          <button
            className="menu-item"
            onClick={() => {
              disconnect();
              setOpen(false);
            }}
          >
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}

/** The header's privacy key status */
export function PrivacyKeyChip() {
  const { isConnected, chainId } = useAccount();
  const key = usePrivacyKey();
  const action = useAction();
  if (!isConnected || chainId !== chain.id || !key.contracts.length) return null;
  if (key.ready)
    return (
      <span className="chip chip-static chip-ok" title="You can view your encrypted balances">
        <KeyIcon /> Private balance access ready
      </span>
    );
  return (
    <button
      className="chip chip-warn"
      disabled={action.pending || key.checking}
      onClick={() => action.run(async () => key.grant(), { success: "Privacy key generated" })}
    >
      {action.pending ? <span className="spinner" /> : <KeyIcon />}
      {action.pending ? "Sign in your wallet…" : "Generate private balance keys"}
    </button>
  );
}

/** The one primary button a form shows until the user can act: never more than one step at a time */
export function GateButton({ step }: { step: Exclude<GateStep, "ready"> }) {
  const key = usePrivacyKey();
  const action = useAction();
  if (step === "connect") return <ConnectWallet block />;
  if (step === "switch") return <SwitchNetwork block />;
  return (
    <div className="stack-sm">
      <ActionButton
        block
        action={action}
        disabled={key.checking}
        onRun={() => action.run(async () => key.grant(), { success: "Privacy key generated" })}
      >
        <KeyIcon size={16} /> Generate private balance keys
      </ActionButton>
      <p className="hint">
        Sign once at no cost. This lets you view your encrypted balances; the Zama network can decrypt them for you
        alone.
      </p>
      <ActionError action={action} />
    </div>
  );
}
