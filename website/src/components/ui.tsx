import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { Address } from "viem";

import type { Action } from "../hooks/useAction";
import { explorerAddress, shortAddress } from "../lib/format";

// ---------------------------------------------------------------------------------------------
// Icons (inline, so they follow currentColor)
// ---------------------------------------------------------------------------------------------

const svg = (size: number, children: ReactNode) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const LockIcon = ({ size = 14 }: { size?: number }) =>
  svg(size, <><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>);
export const KeyIcon = ({ size = 14 }: { size?: number }) =>
  svg(size, <><circle cx="7.5" cy="15.5" r="4.5" /><path d="m10.7 12.3 9.3-9.3M17 6l3 3M14 9l2 2" /></>);
export const EyeIcon = ({ size = 14 }: { size?: number }) =>
  svg(size, <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>);
export const ShieldIcon = ({ size = 14 }: { size?: number }) =>
  svg(size, <path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Z" />);
export const CheckIcon = ({ size = 12 }: { size?: number }) => svg(size, <path d="M5 12.5 10 17l9-10" />);
export const InfoIcon = ({ size = 15 }: { size?: number }) =>
  svg(size, <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>);
export const WarnIcon = ({ size = 15 }: { size?: number }) =>
  svg(size, <><path d="M12 3 2 20h20L12 3Z" /><path d="M12 10v4M12 17h.01" /></>);
export const CopyIcon = ({ size = 13 }: { size?: number }) =>
  svg(size, <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h8" /></>);
export const ClockIcon = ({ size = 14 }: { size?: number }) =>
  svg(size, <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>);
export const UsersIcon = ({ size = 14 }: { size?: number }) =>
  svg(size, <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18.5 14.8c1.6.8 2.7 2.6 3 5.2" /></>);

// ---------------------------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------------------------

type Variant = "primary" | "secondary" | "ghost";

interface ActionButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> {
  action: Action;
  onRun: () => void;
  variant?: Variant;
  block?: boolean;
  small?: boolean;
}

/** A button bound to one action: disabled and showing the current step from click to confirmation */
export function ActionButton({ action, onRun, variant = "primary", block, small, children, disabled, className, ...rest }: ActionButtonProps) {
  const classes = ["btn", `btn-${variant}`, block && "btn-block", small && "btn-sm", action.pending && "btn-pending", className]
    .filter(Boolean)
    .join(" ");
  return (
    <button {...rest} className={classes} disabled={disabled || action.pending} onClick={onRun} aria-busy={action.pending}>
      {action.pending && <span className="spinner" />}
      {action.pending ? action.step : children}
    </button>
  );
}

export function Button({ variant = "primary", block, small, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; block?: boolean; small?: boolean }) {
  const classes = ["btn", `btn-${variant}`, block && "btn-block", small && "btn-sm", className].filter(Boolean).join(" ");
  return <button {...rest} className={classes} />;
}

/** The error an action left, kept next to its button until the next try */
export function ActionError({ action }: { action: Action }) {
  if (!action.error) return null;
  return (
    <div className="notice notice-error" role="alert">
      <WarnIcon />
      <span>{action.error}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Bits
// ---------------------------------------------------------------------------------------------

export function Notice({ kind = "info", children }: { kind?: "info" | "cipher" | "warn" | "success" | "error"; children: ReactNode }) {
  const icon = kind === "warn" || kind === "error" ? <WarnIcon /> : kind === "cipher" ? <LockIcon size={15} /> : <InfoIcon />;
  return (
    <div className={`notice notice-${kind}`}>
      {icon}
      <div>{children}</div>
    </div>
  );
}

export function Spinner() {
  return <span className="spinner" aria-label="Loading" />;
}

/** A deterministic colour blob from an address, so the same account always looks the same */
export function Avatar({ address }: { address: Address }) {
  const hue = parseInt(address.slice(2, 6), 16) % 360;
  const hue2 = (hue + 60) % 360;
  return (
    <span className="avatar" style={{ background: `linear-gradient(135deg, hsl(${hue} 70% 58%), hsl(${hue2} 70% 45%))` }} />
  );
}

/** An address: truncated, linked to the explorer, copyable */
export function AddressLink({ address, label }: { address: Address; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="addr">
      {label && <span>{label}</span>}
      <a href={explorerAddress(address)} target="_blank" rel="noreferrer" title={address}>
        {shortAddress(address)}
      </a>
      <button
        className="icon-btn"
        aria-label={`Copy ${label ?? "address"}`}
        title={copied ? "Copied" : "Copy address"}
        onClick={async () => {
          await navigator.clipboard.writeText(address);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </button>
    </span>
  );
}

interface AmountInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  unit: string;
  invalid?: boolean;
  onMax?: () => void;
  available?: ReactNode;
  disabled?: boolean;
}

export function AmountInput({ id, label, value, onChange, unit, invalid, onMax, available, disabled }: AmountInputProps) {
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        <span>{label}</span>
        {available && <span className="faint num">{available}</span>}
      </label>
      <div className={`input-wrap${invalid ? " invalid" : ""}`}>
        <input
          id={id}
          className="input"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, ""))}
        />
        {onMax && (
          <button type="button" className="max-btn" onClick={onMax} disabled={disabled}>
            MAX
          </button>
        )}
        <span className="input-unit">{unit}</span>
      </div>
    </div>
  );
}
