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

The SDK's own `vaults` module is not used: it targets Zama's batcher contracts (`join`, `paused`, `closed`,
callback deadlines), which this project's `VaultBatcher` does not implement. The batchers are read and called with
wagmi, from ABIs generated off the Foundry build.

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
└── components/    portfolio, deposit/redeem/shield forms, batch board, your batches, manager console
scripts/           sync-deployment.mjs, generate-abis.mjs
```
