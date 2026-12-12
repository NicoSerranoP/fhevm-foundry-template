import { useZamaSDK } from "@zama-fhe/react-sdk";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { useConnections } from "wagmi";
import { connect, disconnect, getConnection, switchConnection } from "wagmi/actions";

import { batcherAbi } from "../abi/generated";
import { confidentialVault, type Side } from "../config/deployment";
import { chain, wagmiConfig } from "../config/wagmi";
import { useNow } from "../hooks/useNow";
import { BatchState } from "../lib/batch";
import { demoPublicClient } from "./clients";
import { CONNECTOR_ID, DEMO_AMOUNT, FUNDER_KEY, STALL_MS } from "./config";
import { DemoContext, type DemoApi } from "./context";
import { quitDirect, quoteFunding, sweepBack } from "./funding";
import { deriveStep, estimateRemaining } from "./machine";
import { useDemoRunner } from "./runner";
import { clearSession, getSession, saveSession, updateSession, useDemoSession } from "./session";
import { useDemoSnapshot } from "./snapshot";

const demoConnector = () => wagmiConfig.connectors.find((c) => c.id === CONNECTOR_ID);

function DemoEngine({ children }: { children: ReactNode }) {
  const session = useDemoSession();
  const snap = useDemoSnapshot(session);
  const sdk = useZamaSDK();
  const connections = useConnections();
  // Re-derived every second: countdowns, stall timers
  const now = useNow(1000) * 1000;

  const input = session ? { session, snap, now, stall: STALL_MS } : undefined;
  const derived = input ? deriveStep(input) : undefined;
  const eta = input && derived ? estimateRemaining(input, derived) : undefined;
  const { role, activity } = useDemoRunner(session, snap, derived);

  const [panelOpen, setPanelOpen] = useState(() => !!getSession());
  const [intro, setIntro] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string>();
  const [ending, setEnding] = useState(false);

  const quote = useQuery({
    queryKey: ["demo-quote"],
    queryFn: quoteFunding,
    enabled: intro && !session,
    refetchInterval: 30_000,
  });

  // When a step first became active: the ETA and the stall warnings count from it
  const step = derived?.step;
  useEffect(() => {
    if (!step || !session || session.stepSince[step]) return;
    updateSession((s) => (s.stepSince[step] ? s : { ...s, stepSince: { ...s.stepSince, [step]: Date.now() } }));
  }, [step, session]);

  const start = useCallback(async () => {
    setStarting(true);
    setStartError(undefined);
    try {
      const q = await quoteFunding();
      if (!q.ok) throw new Error(q.reason);
      const key = generatePrivateKey();
      const startBlock = await demoPublicClient.getBlockNumber();
      saveSession({
        v: 1,
        id: crypto.randomUUID(),
        createdAt: Date.now(),
        key,
        address: privateKeyToAccount(key).address,
        startBlock: startBlock.toString(),
        status: "running",
        amount: DEMO_AMOUNT.toString(),
        sides: {},
        txs: {},
        stepSince: { "setup.account": Date.now() },
      });
      const connector = demoConnector();
      if (!connector) throw new Error("The demo connector is not registered.");
      // A demo connection left over from a run ended elsewhere still holds that run's account
      if (wagmiConfig.state.connections.has(connector.uid)) await disconnect(wagmiConfig, { connector });
      await connect(wagmiConfig, { connector, chainId: chain.id });
      setIntro(false);
      setPanelOpen(true);
    } catch (error) {
      setStartError(error instanceof Error ? error.message : String(error));
    } finally {
      setStarting(false);
    }
  }, []);

  const pause = useCallback(() => updateSession((s) => ({ ...s, status: "paused", pauseReason: "user" })), []);
  const resume = useCallback(
    () => updateSession((s) => ({ ...s, status: s.swept ? "done" : "running", pauseReason: undefined, error: undefined })),
    [],
  );

  const end = useCallback(async () => {
    const s = getSession();
    if (!s) return;
    setEnding(true);
    // Stop the runner first; nothing below goes through wagmi's current account
    if (s.status === "running") updateSession((x) => ({ ...x, status: "paused", pauseReason: "user" }));
    try {
      const vault = confidentialVault!;
      for (const side of ["deposit", "redeem"] as Side[]) {
        const record = s.sides[side];
        if (!record || record.claimTx || record.quitTx) continue;
        const batcher = side === "deposit" ? vault.depositBatcher : vault.redeemBatcher;
        const batchId = BigInt(record.batchId);
        const state = await demoPublicClient
          .readContract({ address: batcher, abi: batcherAbi, functionName: "batchState", args: [batchId] })
          .catch(() => undefined);
        // A deposit still in an open (or cancelled) batch comes back; one already at the vault stays claimable
        if (state === BatchState.Pending || state === BatchState.Canceled)
          await quitDirect(s.key, batcher, batchId).catch((e) => console.warn("[demo] quit on end failed", e));
      }
      if (!s.swept) await sweepBack(s.key).catch((e) => console.warn("[demo] sweep on end failed", e));
      // Forget the demo account's privacy key, only while it is the SDK's signer: never the visitor's own
      const current = getConnection(wagmiConfig);
      if (current.connector?.id === CONNECTOR_ID) await sdk.permits.clear().catch(() => {});
      const connector = demoConnector();
      if (connector && wagmiConfig.state.connections.has(connector.uid)) await disconnect(wagmiConfig, { connector });
    } finally {
      clearSession();
      setPanelOpen(false);
      setEnding(false);
    }
  }, [sdk]);

  const switchBack = useCallback(async () => {
    const connector = demoConnector();
    if (!connector) return;
    if (wagmiConfig.state.connections.has(connector.uid)) await switchConnection(wagmiConfig, { connector });
    else await connect(wagmiConfig, { connector, chainId: chain.id });
  }, []);

  const otherConnection = connections.find((c) => c.connector.id !== CONNECTOR_ID);
  const switchToWallet = useCallback(async () => {
    if (otherConnection) await switchConnection(wagmiConfig, { connector: otherConnection.connector });
  }, [otherConnection]);

  const api = useMemo<DemoApi>(
    () => ({
      session,
      snap,
      derived,
      eta,
      role,
      activity,
      panelOpen,
      setPanelOpen,
      intro,
      openIntro: () => {
        setIntro(true);
        setStartError(undefined);
        setPanelOpen(true);
      },
      closeIntro: () => setIntro(false),
      quote: quote.data,
      quoteLoading: quote.isLoading,
      start,
      starting,
      startError,
      pause,
      resume,
      end,
      ending,
      switchBack,
      switchToWallet,
      hasOtherWallet: !!otherConnection,
    }),
    [session, snap, derived, eta, role, activity, panelOpen, intro, quote.data, quote.isLoading, start, starting, startError, pause, resume, end, ending, switchBack, switchToWallet, otherConnection],
  );

  return <DemoContext.Provider value={api}>{children}</DemoContext.Provider>;
}

/**
 * The "Run demo" walkthrough's state, for the whole app. Without a demo faucet key (VITE_DEMO_PRIVATE_KEY) or a
 * deployed vault it provides nothing, and the demo's button and panel stay hidden.
 */
export function DemoProvider({ children }: { children: ReactNode }) {
  if (!FUNDER_KEY || !confidentialVault) return <DemoContext.Provider value={null}>{children}</DemoContext.Provider>;
  return <DemoEngine>{children}</DemoEngine>;
}
