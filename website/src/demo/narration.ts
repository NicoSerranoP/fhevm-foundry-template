import type { Side } from "../config/deployment";
import type { StepId } from "./steps";

export type Actor = "browser" | "faucet" | "you" | "chain" | "keeper" | "manager" | "zama";
export type Privacy = "offchain" | "public" | "encrypted" | "aggregate";

export const ACTOR_LABEL: Record<Actor, string> = {
  browser: "Your browser",
  faucet: "Demo faucet",
  you: "You",
  chain: "The vault",
  keeper: "Bot (anyone can do it)",
  manager: "Pool manager",
  zama: "Zama network",
};

export const PRIVACY_LABEL: Record<Privacy, { label: string; className: string }> = {
  offchain: { label: "Off-chain", className: "tag-ok" },
  public: { label: "Public", className: "tag-public" },
  encrypted: { label: "Encrypted", className: "tag-private" },
  aggregate: { label: "Only the total is shown", className: "tag-accent" },
};

export interface StepCopy {
  title: string;
  actor: Actor;
  privacy: Privacy;
  /** What happens, in one or two sentences */
  body: string;
  /** What anyone can read on chain, and what stays private */
  sees?: { public: string; hidden: string };
  /** The part of the page the step is about ("Show me") */
  anchor?: string;
}

const SETUP: Record<string, StepCopy> = {
  "setup.account": {
    title: "Create a throwaway account",
    actor: "browser",
    privacy: "offchain",
    body: "A fresh test wallet, made in your browser. Its key never leaves this page.",
    anchor: "portfolio",
  },
  "setup.fund": {
    title: "Fund it with test ETH",
    actor: "faucet",
    privacy: "public",
    body: "A small amount of test ETH pays for transaction fees. What is left goes back at the end.",
    sees: { public: "A test ETH transfer.", hidden: "Nothing yet." },
  },
  "setup.key": {
    title: "Create your private viewing key",
    actor: "you",
    privacy: "offchain",
    body: "One free signature. It lets only this wallet see its own encrypted balances.",
    sees: { public: "Nothing.", hidden: "The key, kept in this browser." },
    anchor: "portfolio",
  },
  "setup.mint": {
    title: "Mint 10 test USDC",
    actor: "you",
    privacy: "public",
    body: "Test USDC stands in for real USDC. Anyone can mint it.",
    sees: { public: "The minted amount.", hidden: "–" },
  },
  "setup.shield": {
    title: "Move the USDC into your private balance",
    actor: "you",
    privacy: "public",
    body: "Public USDC becomes cUSDC, a private version. From here on, the balance is hidden.",
    sees: { public: "The amount moved in.", hidden: "Your balance from here on." },
    anchor: "portfolio",
  },
};

function sideCopy(side: Side): Record<string, StepCopy> {
  const dep = side === "deposit";
  const from = dep ? "cUSDC" : "cTSHARE";
  const to = dep ? "cTSHARE" : "cUSDC";
  const batchAnchor = `${side}-batch`;
  return {
    [`${side}.join`]: {
      title: dep ? "Join the deposit batch with 10 cUSDC" : "Join the withdrawal batch with your cTSHARE",
      actor: "you",
      privacy: "encrypted",
      body: `Your amount is encrypted in your browser before it is sent. The batch adds it to the group total without anyone seeing it.`,
      sees: { public: `That this wallet joined.`, hidden: `How much ${from} it put in.` },
      anchor: "my-batches",
    },
    [`${side}.window`]: {
      title: "The batch waits for others to join",
      actor: "chain",
      privacy: "encrypted",
      body: "A batch stays open for 30 seconds here, so several investors can pool together.",
      sees: { public: "Who joined, and when.", hidden: "Each amount." },
      anchor: batchAnchor,
    },
    [`${side}.dispatch`]: {
      title: "Dispatch the batch",
      actor: "keeper",
      privacy: "encrypted",
      body: "Anyone can close a batch once its time is up. The total is then prepared to be revealed.",
      sees: { public: "That the batch closed.", hidden: "The total, for now." },
      anchor: batchAnchor,
    },
    [`${side}.decrypt`]: {
      title: "Reveal only the total, send it to the pool",
      actor: "zama",
      privacy: "aggregate",
      body: "The Zama network reveals the batch total, never individual amounts. The pool receives one single request for the whole batch.",
      sees: { public: "The batch total.", hidden: "Who put in how much." },
      anchor: batchAnchor,
    },
    [`${side}.approve`]: {
      title: dep ? "Pool manager approves the deposit" : "Pool manager approves the withdrawal",
      actor: "manager",
      privacy: "public",
      body: "In a real pool, the manager reviews each request first. In this demo a bot approves it within seconds.",
      sees: { public: "The approved amount.", hidden: "–" },
      anchor: batchAnchor,
    },
    [`${side}.fulfil`]: {
      title: dep ? "Pool manager issues the shares" : "Pool manager pays out the USDC",
      actor: "manager",
      privacy: "public",
      body: dep
        ? "The manager issues pool shares at the current share price."
        : "The manager redeems the shares at the current share price, yield included.",
      sees: { public: "The share price and the shares.", hidden: "–" },
      anchor: batchAnchor,
    },
    [`${side}.deliver`]: {
      title: "Hand the result to the vault",
      actor: "keeper",
      privacy: "public",
      body: "The pool's result is passed on so investors can claim their part.",
      sees: { public: `The ${dep ? "shares" : "USDC"} ready to claim.`, hidden: "–" },
      anchor: batchAnchor,
    },
    [`${side}.settle`]: {
      title: "Fix the price for everyone",
      actor: "keeper",
      privacy: "public",
      body: "Everyone in the batch gets the same rate, so the batch is now final.",
      sees: { public: "The batch rate.", hidden: "What each investor gets." },
      anchor: batchAnchor,
    },
    [`${side}.claim`]: {
      title: `Claim your ${to}`,
      actor: "you",
      privacy: "encrypted",
      body: `Your hidden deposit is multiplied by the public rate, and you receive ${to} that stay hidden.`,
      sees: { public: "That this wallet claimed.", hidden: `How much ${to} it got.` },
      anchor: "my-batches",
    },
    [`${side}.reveal`]: {
      title: `See your ${to} balance`,
      actor: "you",
      privacy: "offchain",
      body: `Your viewing key shows your new ${to} balance to you alone. On chain it stays hidden.`,
      sees: { public: "Nothing.", hidden: `Your ${to} balance.` },
      anchor: "portfolio",
    },
  };
}

const FINISH: Record<string, StepCopy> = {
  "finish.unshield": {
    title: "Turn cUSDC back into USDC",
    actor: "you",
    privacy: "public",
    body: "Leaving the private balance makes this amount public. Two transactions.",
    sees: { public: "The amount moved out.", hidden: "–" },
    anchor: "portfolio",
  },
  "finish.sweep": {
    title: "Return the leftover test ETH",
    actor: "browser",
    privacy: "public",
    body: "The unused test ETH goes back for the next visitor.",
  },
  done: {
    title: "Done",
    actor: "browser",
    privacy: "offchain",
    body: "A full deposit and withdrawal. The pool saw only batch totals, never your amount.",
  },
};

const COPY: Record<string, StepCopy> = { ...SETUP, ...sideCopy("deposit"), ...sideCopy("redeem"), ...FINISH };

export const copyFor = (step: StepId): StepCopy => COPY[step];

export const GROUPS: { title: string; prefix: string }[] = [
  { title: "Setup", prefix: "setup." },
  { title: "Deposit: USDC into the pool", prefix: "deposit." },
  { title: "Withdraw: shares back to USDC", prefix: "redeem." },
  { title: "Finish", prefix: "finish." },
];
