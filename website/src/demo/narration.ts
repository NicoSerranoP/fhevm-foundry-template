import type { Side } from "../config/deployment";
import type { StepId } from "./steps";

export type Actor = "browser" | "faucet" | "you" | "chain" | "keeper" | "manager" | "zama";
export type Privacy = "offchain" | "public" | "encrypted" | "aggregate";

export const ACTOR_LABEL: Record<Actor, string> = {
  browser: "Your browser",
  faucet: "Demo faucet",
  you: "You",
  chain: "The batcher",
  keeper: "Keeper (anyone)",
  manager: "Pool manager",
  zama: "Zama network",
};

export const PRIVACY_LABEL: Record<Privacy, { label: string; className: string }> = {
  offchain: { label: "Off-chain", className: "tag-ok" },
  public: { label: "Public", className: "tag-public" },
  encrypted: { label: "Encrypted", className: "tag-private" },
  aggregate: { label: "Only the total is revealed", className: "tag-accent" },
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
    body: "Your browser generates a fresh Sepolia account for this demo. Its key never leaves this page; the app now shows that account.",
    anchor: "portfolio",
  },
  "setup.fund": {
    title: "Fund it with test ETH",
    actor: "faucet",
    privacy: "public",
    body: "The demo faucet sends a little Sepolia ETH for gas. Whatever is left goes back at the end.",
    sees: { public: "An ETH transfer to the throwaway account.", hidden: "Nothing to hide yet." },
  },
  "setup.key": {
    title: "Generate a privacy key",
    actor: "you",
    privacy: "offchain",
    body: "One EIP-712 signature, no gas: it creates an FHE key pair that lets the Zama network re-encrypt this account's balances and deposits for it alone.",
    sees: { public: "Nothing: the signature stays in the browser.", hidden: "The key pair, kept in this browser." },
    anchor: "portfolio",
  },
  "setup.mint": {
    title: "Mint 10 test USDC",
    actor: "you",
    privacy: "public",
    body: "The pool's USDC is a Sepolia stand-in anyone can mint.",
    sees: { public: "The minted amount: plain ERC-20.", hidden: "–" },
  },
  "setup.shield": {
    title: "Move test USDC into your private balance",
    actor: "you",
    privacy: "public",
    body: "Wrapping turns public USDC into confidential cUSDC (ERC-7984). From now on the balance is a ciphertext.",
    sees: { public: "The amount shielded: wrapping is public.", hidden: "The cUSDC balance from here on." },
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
      title: dep ? "Encrypt 10 cUSDC and join the deposit batch" : "Encrypt your cTSHARE and join the withdrawal batch",
      actor: "you",
      privacy: "encrypted",
      body: `The amount is encrypted in your browser, with a proof, and sent with confidentialTransferAndCall: the batcher adds it to the batch total without ever seeing it.`,
      sees: { public: `That this account joined the batch (a Joined event).`, hidden: `How much ${from} it joined with.` },
      anchor: "my-batches",
    },
    [`${side}.window`]: {
      title: "The batch gathers participants",
      actor: "chain",
      privacy: "encrypted",
      body: "A batch stays open for minBatchAge (120 s here) so several people can join it. Only one batch per side is at the vault at a time.",
      sees: { public: "Who joined, and when.", hidden: "Each amount, and the running total." },
      anchor: batchAnchor,
    },
    [`${side}.dispatch`]: {
      title: "Dispatch the batch",
      actor: "keeper",
      privacy: "encrypted",
      body: "Anyone may close a batch once it is old enough. Dispatching unwraps the encrypted total and marks it for public decryption.",
      sees: { public: "That the batch was dispatched.", hidden: "The total, still a ciphertext." },
      anchor: batchAnchor,
    },
    [`${side}.decrypt`]: {
      title: "Decrypt only the total, send it to the vault",
      actor: "zama",
      privacy: "aggregate",
      body: "The Zama network decrypts the batch total with a proof (never the individual amounts). The first dispatchBatchCallback checks the proof and requests the total from the Centrifuge vault.",
      sees: { public: "The batch total, as one ERC-7540 request.", hidden: "Who put in how much." },
      anchor: batchAnchor,
    },
    [`${side}.approve`]: {
      title: dep ? "Pool manager approves the deposit" : "Pool manager approves the withdrawal",
      actor: "manager",
      privacy: "public",
      body: "ERC-7540 is asynchronous: the pool manager approves requests after its own checks. Here the keeper holds a manager key, so it approves within seconds.",
      sees: { public: "The approved amount (the batch total).", hidden: "–" },
      anchor: batchAnchor,
    },
    [`${side}.fulfil`]: {
      title: dep ? "Pool manager issues the shares" : "Pool manager withdraws the shares",
      actor: "manager",
      privacy: "public",
      body: dep
        ? "The manager issues pool shares for the approved assets, at the pool's share price."
        : "The manager withdraws the approved shares and pays out USDC at the pool's share price, yield included.",
      sees: { public: "The share price and the shares issued or revoked.", hidden: "–" },
      anchor: batchAnchor,
    },
    [`${side}.deliver`]: {
      title: "Deliver the fulfilment to the vault",
      actor: "keeper",
      privacy: "public",
      body: "The pool's result is delivered to the vault, where it becomes available for individual claims.",
      sees: { public: `The ${dep ? "shares" : "USDC"} claimable by the batcher.`, hidden: "–" },
      anchor: batchAnchor,
    },
    [`${side}.settle`]: {
      title: "Settle the batch",
      actor: "keeper",
      privacy: "public",
      body: "The second dispatchBatchCallback claims from the vault, wraps the output, and fixes one exchange rate for everyone in the batch.",
      sees: { public: "The batch's exchange rate.", hidden: "What each participant will receive." },
      anchor: batchAnchor,
    },
    [`${side}.claim`]: {
      title: `Claim your ${to}`,
      actor: "you",
      privacy: "encrypted",
      body: `The batcher multiplies your encrypted deposit by the public rate, under encryption, and sends you encrypted ${to}.`,
      sees: { public: "That this account claimed.", hidden: `How much ${to} it received.` },
      anchor: "my-batches",
    },
    [`${side}.reveal`]: {
      title: `See your ${to} balance`,
      actor: "you",
      privacy: "offchain",
      body: `Your privacy key decrypts the new ${to} balance for you alone: on chain it is still a ciphertext.`,
      sees: { public: "Nothing.", hidden: `Your ${to} balance.` },
      anchor: "portfolio",
    },
  };
}

const FINISH: Record<string, StepCopy> = {
  "finish.unshield": {
    title: "Move cUSDC back to USDC",
    actor: "you",
    privacy: "public",
    body: "Unshielding makes the amount public: the Zama network decrypts it so the wrapper can release USDC. Two transactions.",
    sees: { public: "The amount unshielded.", hidden: "–" },
    anchor: "portfolio",
  },
  "finish.sweep": {
    title: "Return the leftover test ETH",
    actor: "browser",
    privacy: "public",
    body: "The throwaway account sends what it did not spend on gas back to the demo faucet, for the next visitor.",
  },
  done: {
    title: "Done",
    actor: "browser",
    privacy: "offchain",
    body: "A full deposit and withdrawal, with every individual amount encrypted from end to end.",
  },
};

const COPY: Record<string, StepCopy> = { ...SETUP, ...sideCopy("deposit"), ...sideCopy("redeem"), ...FINISH };

export const copyFor = (step: StepId): StepCopy => COPY[step];

export const GROUPS: { title: string; prefix: string }[] = [
  { title: "Setup", prefix: "setup." },
  { title: "Deposit: USDC into the pool, privately", prefix: "deposit." },
  { title: "Withdraw: shares back to USDC, privately", prefix: "redeem." },
  { title: "Finish", prefix: "finish." },
];
