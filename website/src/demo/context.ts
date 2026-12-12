import { createContext, useContext } from "react";

import type { FundingQuote } from "./funding";
import type { Derived } from "./machine";
import type { RunnerActivity, RunnerRole } from "./runner";
import type { DemoSession } from "./session";
import type { DemoSnapshot } from "./snapshot";

export interface DemoApi {
  session?: DemoSession;
  snap: DemoSnapshot;
  derived?: Derived;
  /** Seconds left, roughly */
  eta?: number;
  role: RunnerRole;
  activity?: RunnerActivity;
  panelOpen: boolean;
  setPanelOpen(open: boolean): void;
  /** The intro card, before a run starts */
  intro: boolean;
  openIntro(): void;
  closeIntro(): void;
  quote?: FundingQuote;
  quoteLoading: boolean;
  start(): Promise<void>;
  starting: boolean;
  startError?: string;
  pause(): void;
  resume(): void;
  /** Ends the run: takes back a deposit still in an open batch, returns the ETH, forgets the account */
  end(): Promise<void>;
  ending: boolean;
  /** Makes the demo account the app's current one again */
  switchBack(): Promise<void>;
  /** Switches the app back to the visitor's own wallet, pausing nothing (the runner waits) */
  switchToWallet(): Promise<void>;
  /** Whether the visitor has a wallet connected besides the demo */
  hasOtherWallet: boolean;
}

export const DemoContext = createContext<DemoApi | null>(null);

/** The demo, or null when the build has no demo faucet key or no deployed vault */
export const useDemo = () => useContext(DemoContext);
