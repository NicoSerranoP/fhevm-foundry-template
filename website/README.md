# Confidential RWA Vault: the app

The user interface of the Zama Confidential Vault over the Centrifuge Sepolia pool (see
[`../script/sepolia/README.md`](../script/sepolia/README.md) for the contracts). Users shield USDC, deposit it into
the Centrifuge RWA pool with an encrypted amount, follow the asynchronous ERC-7540 settlement, claim their shares,
and redeem them, yield included, the same way.

Built with React, Vite, wagmi/viem and the [Zama SDK](https://docs.zama.org/protocol/sdk)
(`@zama-fhe/react-sdk` and `@zama-fhe/sdk` **3.9.2**).

## Run it

```bash
cd website
npm install
npm run sync     # reads the deployment records at the repo root into src/config/deployment.json
npm run dev      # http://localhost:5173
```

`npm run sync` needs the Centrifuge records (`forge soldeer install` at the repo root) and, for the vault itself,
`deployments/sepolia-<id>/confidential-vault.json`, which `ConfidentialVault.s.sol`'s `deploy` writes.
`DEPLOYMENT_ID` picks the deployment, as for the scripts (default `nico2`). Without a vault record the app shows
the live pool and how to deploy. To point the app at another deployment without syncing, set the `VITE_*`
addresses in `.env.local` (see `.env.example`).

| Script | |
| --- | --- |
| `npm run dev` | Dev server |
| `npm run build` | Typecheck and build to `dist/` |
| `npm run preview` | Serve the build |
| `npm run sync` | Copy the deployment records into the app |
| `npm run abis` | Regenerate `src/abi/generated.ts` from the Foundry build (`forge build` first) |
| `npm run keeper` | Run the [keeper](#the-keeper) from Node: one tick, or `-- --loop` |
| `npm run lint` / `npm run typecheck` | Checks |

## What the user does

1. **Connect** a browser wallet on Sepolia.
2. **Generate a privacy key**: one EIP-712 signature, no gas. The SDK creates an FHE key pair and a permit that
   lets the Zama network re-encrypt, for this wallet only, its cUSDC and cTSHARE balances and its batch deposits.
   It stays in IndexedDB for 30 days.
3. **Deposit** an amount of USDC. If the confidential balance is short, the form first shields the difference
   (USDC → cUSDC, public), then encrypts the amount in the browser and joins the open deposit batch with
   `confidentialTransferAndCall`, so the amount never appears on chain.
4. **Follow the batch.** It gathers deposits for `minBatchAge`, then:
   dispatch → the Zama network decrypts the batch **total** → the total is requested from the Centrifuge vault →
   the pool manager approves it (asynchronous, after off-chain checks) → the fulfilment is delivered to the vault →
   the batch settles at a fixed exchange rate. Every step but the manager's is permissionless, so the app offers
   it to whoever is looking. If the manager leaves the request unsettled past the batcher's `callbackDeadline`,
   anyone can **cancel** it: the vault returns what was not approved, and the batch settles on what came back.
   A batch worth under 1 USDC in total (`minAssets`) is cancelled instead of sent to the vault.
5. **Claim** the encrypted pool shares (cTSHARE). In a batch the vault settled partly fulfilled and partly
   cancelled, the same claim also refunds the unfilled share of the deposit in cUSDC; if the vault filled under
   1 USDC of it, the claim is a refund only.
6. **Redeem** shares the same way and claim cUSDC at the redemption batch's rate, which carries the pool's yield;
   **unshield** cUSDC back to USDC.

When the connected wallet manages the pool (the replica's manager is an EOA), a **pool manager console** appears
with the manager's steps (approve, issue or revoke, deliver, update the share price), so a demo can run a whole
cycle from the app. Investors never see it.

With a keeper key configured, none of this needs anyone: the [keeper](#the-keeper) runs every step but the join and
the claim from whichever page is open.

## How it uses the Zama SDK

| Need | SDK |
| --- | --- |
| Provider, Sepolia FHEVM config, relayer | `ZamaProvider`, `createConfig` (`@zama-fhe/react-sdk/wagmi`), `sepolia` (`@zama-fhe/sdk/chains`), `web()` |
| Privacy key | `useGrantPermit`, `useHasPermit` |
| Encrypted balances | `useConfidentialBalance` |
| Shield / unshield | `useShield`, `useUnshield`, `usePendingUnshield`, `useResumeUnshield` |
| Join a batch with an encrypted amount | `useConfidentialTransferAndCall` (to the batcher) |
| The user's batch deposits | `useDecryptValues` on `deposits(batchId, user)` handles |
| Settling a batch | `sdk.decryption.decryptPublicValues` on `unwrapRequestId(batchId)`: its clear value and proof go to `dispatchBatchCallback` |
| The keeper's decryption, in a Web Worker or Node | `createConfig` (`@zama-fhe/sdk`) with `ViemProvider` (`@zama-fhe/sdk/viem`), `memoryStorage` and `web()` or `node()`, then `sdk.decryption.decryptPublicValues` |

The app reads and calls the batchers with wagmi, from ABIs generated off the Foundry build, rather than through
the SDK's own `vaults` module. The batchers do implement what that module and Zama's multi-vault router rely on
(`join`, `paused`, `closed`, the per-batch getters), so they can join an SDK vault group later (see
[`../script/sepolia/README.md`](../script/sepolia/README.md)).

## The keeper

The demo has no backend and no cron job. Instead, every visitor's page runs a **keeper** that pushes each pending
step of both batchers' pipelines, so a user only joins and claims:

| Stage (`src/lib/batch.ts`) | Keeper step | Call |
| --- | --- | --- |
| `dispatchable`: the open batch is `minBatchAge` old, has a participant, and nothing is in flight | `dispatch` | `dispatchBatch()` |
| `decrypting`: dispatched, not requested yet | `request` | public decryption of `unwrapRequestId(batchId)`, then `dispatchBatchCallback(batchId, cleartext, proof)` |
| `awaitingManager`, deposit | `approveDeposits`, then `issueShares` | `hub.managerCall` with the BatchRequestManager payloads of `useManager.ts`, approving the whole `pendingDeposit` |
| `awaitingManager`, redeem | `approveRedeems`, then `revokeShares` | the same, for `pendingRedeem` |
| `awaitingNotify` | `notify` | `notifyDeposit` / `notifyRedeem` with `maxDepositClaims` / `maxRedeemClaims` |
| `settleable` | `settle` | `dispatchBatchCallback` again, with the same KMS answer |

It never claims, quits, cancels or moves the share price. Issuance and revocation use the share class's current
price. The manager steps run only when the key manages the pool (`hubRegistry.manager(poolId, keeper)`) and one of
the batchers has a request waiting for them.

**Turning it on.** Set `VITE_KEEPER_PRIVATE_KEY` in `.env.local` (see `.env.example`), fund the address with a little
Sepolia ETH, and make it a manager of the pool (`hub.updateHubManager`) for the manager steps. Without the variable
the keeper stays off. `?keeper=0` (or `off`, `false`) in the page's address turns it off for that page load, e.g.
while developing. **The key ships in the bundle**, like every `VITE_` value: anyone can read it and spend its gas,
and, as a pool manager, approve and issue on the pool, set share prices, add or remove other managers and withdraw the pool's escrowed assets. That is acceptable only for a demo key on a demo pool.

**In the browser.** `useKeeper()` (mounted once, in `App.tsx`) starts a module Web Worker
(`src/keeper/browser/worker.ts`) that runs the loop off the main thread, public decryption included: the Zama SDK's
`web()` relayer works inside a worker (tested on the dev server and the production build), and the keeper never
encrypts, so the SDK's own encryption worker is not used (`offloadEncrypt: false`). One tab per browser runs it: the
worker holds a Web Lock (`navigator.locks`, name `confidential-vault-keeper`) while it runs, and other tabs wait
for it in `standby`, showing the running tab's status (shared on a `BroadcastChannel`). Closing the tab releases
the lock and the next tab takes over. The indicator in the bottom-left corner shows what it is doing; joining a batch
wakes it (`pokeKeeper()`).

**From Node** (a cron job or a backend later): the same core, with Zama's `node()` relayer.

```bash
npm run keeper                       # one tick: every step that is due, then exit (0 = fine, 1 = an error)
npm run keeper -- --loop             # keep running, with the browser's polling and backoff
npm run keeper -- --dry-run          # read and plan only
npm run keeper -- --side deposit     # one batcher; --no-manage skips the manager's steps
```

It reads `KEEPER_PRIVATE_KEY` (or `VITE_KEEPER_PRIVATE_KEY`), `SEPOLIA_RPC_URL` (one URL or a comma-separated list,
or `VITE_SEPOLIA_RPC_URL`; the public RPCs follow) and the `VITE_*_BATCHER_ADDRESS` overrides from the environment,
or from `.env.local`, of which it reads only these keys. Addresses come from `src/config/deployment.json`.

**Many keepers, one key.** Every open page runs the same key, so the keeper assumes it is never alone:

- one tick reads both batchers in two multicalls, takes every due step one transaction at a time, and re-reads the
  chain after each receipt; every step is simulated right before it is sent;
- a step that reverts in simulation (already done, not due yet: `BatchInFlight`, `RequestNotSettled`,
  `EpochNotInSequence`…), a lost nonce race (`nonce too low`, `already known`, `replacement transaction
  underpriced`) or an on-chain revert is logged and skipped, and the next tick looks again;
- it waits a random 0–3 s before each send, holds back while the key has an unmined transaction (most likely another
  visitor's keeper on the same step), and sends at the latest nonce, so two keepers collide on the nonce rather than
  mine a duplicate; a transaction unmined for 3 minutes is replaced at its nonce with 1.5× the current fees;
- it polls every 3 s after a step, every 10 s while a batch is in flight, and backs off from 15 s to 60 s when idle
  (to a batch's `readyAt` when one is about to become due) and from 10 s to 120 s on RPC errors.

**Programmatic interface.** The core (`src/keeper/index.ts`) is plain TypeScript over viem: no React, no wagmi, no
`import.meta.env`, and `.ts` import extensions so Node runs it directly.

```ts
const keeper = createKeeper({ publicClient, walletClient, addresses, publicDecrypt, logger, sides, manage, dryRun, onStatus });
await keeper.tick();          // one pass; returns { sent, skipped, busy, wakeAt, error }
await keeper.run(signal);     // loop until aborted
keeper.poke();                // wake the loop now
keeper.status();              // { address, isManager, balanceWei, sides, action, history, lastError, nextCheckAt, ticks }
```

`publicDecrypt(handles)` returns `{ clearValues, decryptionProof }`; `createPublicDecrypt` (`src/keeper/zama.ts`)
builds it from the Zama SDK with the relayer transport you pass. In the app, `src/keeper/browser` exports
`useKeeper()`, `useKeeperStatus()`, `getKeeperStatus()`, `subscribeKeeper(listener)`, `pokeKeeper()`,
`isKeeperOptedOut()` and `keeperDisabledReason()`. The status says which step the keeper is on:

- `state`: `disabled` (with `disabledReason`: `no-key`, `invalid-key`, `opted-out`, `no-vault`, `unsupported`),
  `starting`, `standby` (another tab runs it; `mirrored` when its status arrived), `running` or `error`;
- `action`: the step in progress, `{ side, step, batchId, phase, txHash? }`, `phase` being `decrypting`,
  `simulating`, `sending` or `confirming`;
- `sides.deposit` / `sides.redeem`: the batch the keeper looks at (`batchId`), its `stage` (`stage.kind` as above),
  the `next` step it would take, `waitingFor` in plain words when it cannot act, and its `lastTx`;
- `history`: the transactions it sent, with their timings; `log`: its latest log lines; `lastError`.

## Demo walkthrough

**Run the live demo**, under the hero, plays the whole pipeline on Sepolia in about 7 to 10 minutes, for a visitor with
no wallet. A panel docked on the right narrates each step: who takes it (you, the keeper, the pool manager, the Zama
network), what anyone can read on chain and what stays encrypted, and the transactions behind it, with a "Show me"
link to the part of the page it changes.

1. **Setup.** The browser generates a throwaway account (`generatePrivateKey`), the demo faucet funds it with a
   little Sepolia ETH, it signs a privacy key, mints 10 test USDC and shields it into cUSDC.
2. **Deposit.** It joins the open deposit batch with an encrypted 10 cUSDC; the keeper dispatches the batch, sends
   the decrypted total to the vault, approves and issues as the pool manager, delivers and settles; the demo claims
   its encrypted cTSHARE and decrypts its balance.
3. **Redeem.** The same with all its cTSHARE, back to cUSDC.
4. **Finish.** It unshields the cUSDC to USDC and sends the unused ETH back to the faucet.

**How it is wired** (`src/demo/`):

- **A hidden wagmi connector** (`connector.ts`, type `demo`, kept out of the wallet list) whose EIP-1193 provider
  holds the throwaway key and signs `eth_sendTransaction`, typed data and messages itself, so the app's own hooks
  and the Zama SDK's wagmi adapter work unchanged on the demo account. A visitor's own wallet stays connected
  alongside it: the header says which account the app shows, and the demo waits while it is not its own.
  `clearCredentialsOnWalletChange: false` (`config/zama.ts`) keeps each account's privacy key across the switch.
- **Progress re-derived from the chain** (`machine.ts`, pure): from the session and a snapshot of balances, batch
  states, BatchRequestManager epochs, events and the keeper's status, it finds the step the run is on, from the
  latest milestone backwards, and the one action to take. Nothing is "remembered as done" that the chain does not
  confirm, so a reload, a second tab, a crashed transaction or another visitor's batch changes nothing.
- **A runner** (`runner.ts`): one tab per browser drives the run (a Web Lock, `zama-demo-runner`), others follow.
  Before broadcasting, the provider records the transaction's hash and nonce in the session; after a reload the
  runner waits for that receipt (or for the nonce to move past it) instead of sending again. Network errors retry
  with backoff; anything else pauses the run with the error and a Retry button.
- **The keeper does the batch's work.** The demo only reads its status. The permissionless steps (dispatch, both
  callbacks, notify) it takes itself only when no keeper runs on the page or the keeper has not acted for 60 s
  (`?demoStall=N` shortens the wait, for testing); the manager's steps it can only wait for, with a warning when
  no keeper runs (`?keeper=0`) or the keeper's key is not a pool manager.
- **The session** (`session.ts`) lives in `localStorage` (`zama-demo:v1`), the throwaway key included: it is a test
  key holding cents of test ETH. **End demo** takes a deposit still in an open batch back (`quit`), returns the
  ETH, forgets the account's privacy key and the session. A deposit already at the vault cannot be taken back: it
  stays claimable by the forgotten account.

**Configuration.** `VITE_DEMO_PRIVATE_KEY` in `.env.local` (see `.env.example`) is the demo faucet. Fund it with a
little Sepolia ETH: each run takes `max(0.0005 ETH, 25M gas × 2 × maxFeePerGas)` (capped at 0.005 ETH) and returns
the rest. Without it the button is hidden. The demo needs the keeper (`VITE_KEEPER_PRIVATE_KEY`, a pool manager)
for the manager's steps. **Both keys ship in the bundle**: anyone can drain the faucet, so keep only test ETH on it.

**Concurrency.** Each visitor runs their own account, so several demos run at once without sharing anything. Two
visitors who join within the same window share one batch (only the sum of their deposits is revealed); otherwise the
second one's batch waits for the first to settle, which the panel says.

**Panel test hooks.** The panel carries `data-demo-phase`, `data-demo-step`, `data-demo-address` and
`data-demo-batch-deposit|redeem`; each step row carries `data-step-id`, `data-status` and `data-sending`, and each
transaction link `data-tx-step`.

## Deploying the app

The SDK's WASM needs a cross-origin isolated page to run multi-threaded, so the host must send
`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. `vercel.json` (Vercel)
and `public/_headers` (Netlify, Cloudflare Pages) do; the dev and preview servers set them in `vite.config.ts`.
Without them the SDK still works, single-threaded.

Set `VITE_SEPOLIA_RPC_URL` to a dedicated RPC for production: the public fallbacks rate-limit. It ships in the
bundle, so restrict its key to your domain.

## Layout

```
src/
├── config/        deployment.json (synced), addresses, wagmi and Zama SDK config
├── abi/           generated.ts: ABI fragments from the Foundry build
├── hooks/         reads (pool, batchers, participants), actions (batch steps, manager), privacy key
├── lib/           batch stages, units and formatting, error messages
├── keeper/        the keeper: its core (plain TypeScript), browser/ (Web Worker, store, useKeeper)
├── demo/          the "Run the live demo" walkthrough: throwaway-account connector, state machine, runner, panel
└── components/    portfolio, deposit/redeem/shield forms, batch board, your batches, manager console, keeper indicator
scripts/           sync-deployment.mjs, generate-abis.mjs, keeper.ts (the keeper from Node)
```
