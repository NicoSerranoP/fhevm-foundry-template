import { createContext, useContext } from "react";
import type { Address } from "viem";

/**
 * The user's FHE decryption key for this vault: one EIP-712 signature generates a key pair and authorizes it
 * to decrypt, for this wallet only, the values the vault's contracts encrypt for it: cUSDC and cShare balances,
 * and each batch deposit (the batchers hold those). The SDK keeps it for 30 days.
 */
export interface PrivacyKey {
  /** The contracts the permit covers */
  contracts: Address[];
  /** True once the user signed: decryptions need no further prompt */
  ready: boolean;
  checking: boolean;
  grant(): Promise<void>;
}

export const PrivacyKeyContext = createContext<PrivacyKey | null>(null);

/** Read from the one PrivacyKeyProvider, so every component sees the key the moment it is granted */
export function usePrivacyKey(): PrivacyKey {
  const key = useContext(PrivacyKeyContext);
  if (!key) throw new Error("usePrivacyKey must be used inside <PrivacyKeyProvider>");
  return key;
}
