import { useGrantPermit, useHasPermit } from "@zama-fhe/react-sdk";
import { useCallback, useMemo, type ReactNode } from "react";
import type { Address } from "viem";
import { useAccount } from "wagmi";

import { confidentialVault } from "../config/deployment";
import { chain } from "../config/wagmi";
import { PrivacyKeyContext, type PrivacyKey } from "../hooks/usePrivacyKey";

const CONTRACTS: Address[] = confidentialVault
  ? [confidentialVault.cUSDC, confidentialVault.cShare, confidentialVault.depositBatcher, confidentialVault.redeemBatcher]
  : [];

/**
 * Holds the privacy key state once for the whole app.
 *
 * The SDK's useGrantPermit removes the permit queries on success instead of invalidating them, so a component
 * already watching them is never told: it would keep showing "no key" until it re-renders for another reason.
 * One observer, refetched right after the grant, keeps every consumer in step.
 */
export function PrivacyKeyProvider({ children }: { children: ReactNode }) {
  const { address, chainId } = useAccount();
  const onChain = chainId === chain.id;
  const has = useHasPermit({ contractAddresses: CONTRACTS }, { enabled: !!address && onChain && CONTRACTS.length > 0 });
  const { mutateAsync } = useGrantPermit();
  const { refetch } = has;

  const grant = useCallback(async () => {
    await mutateAsync(CONTRACTS);
    // An observer's refetch resolves the query again from the cache, so it recovers from the removal
    await refetch();
  }, [mutateAsync, refetch]);

  const ready = !!address && onChain && has.data === true;
  const checking = has.isLoading;
  const value = useMemo<PrivacyKey>(() => ({ contracts: CONTRACTS, ready, checking, grant }), [ready, checking, grant]);

  return <PrivacyKeyContext.Provider value={value}>{children}</PrivacyKeyContext.Provider>;
}
