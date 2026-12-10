import { formatAmount } from "../lib/format";
import { LockIcon, Spinner } from "./ui";

interface EncryptedValueProps {
  /** The decrypted value, once the user's key decrypted it */
  value: bigint | undefined;
  /** No privacy key yet: the value stays a ciphertext */
  locked: boolean;
  loading?: boolean;
  failed?: boolean;
  decimals?: number;
  symbol?: string;
}

/**
 * A value that is encrypted on chain. Others only ever see the ciphertext; the connected user sees the
 * clear value once their privacy key decrypted it.
 */
export function EncryptedValue({ value, locked, loading, failed, decimals, symbol }: EncryptedValueProps) {
  if (locked)
    return (
      <span className="cipher" title="Encrypted on chain. Generate your privacy key to decrypt it.">
        <LockIcon /> ••••••
      </span>
    );
  if (loading)
    return (
      <span className="decrypting">
        <Spinner /> Decrypting…
      </span>
    );
  if (failed)
    return (
      <span className="cipher cipher-failed" title="The Zama network could not decrypt it yet. The app retries on its own.">
        <LockIcon /> Not decrypted yet
      </span>
    );
  if (value === undefined)
    return (
      <span className="cipher" title="Encrypted on chain">
        <LockIcon /> ••••••
      </span>
    );
  return (
    <span className="num">
      {formatAmount(value, decimals)}
      {symbol && <span className="muted"> {symbol}</span>}
    </span>
  );
}
