# Zama Confidential Vault over a Centrifuge RWA pool

A Zama Confidential Vault over a Centrifuge RWA pool (an async ERC-7540 vault), built with Foundry on the FHEVM
protocol by Zama: users deposit and redeem with encrypted amounts through batchers that act as the vault's single
investor. The Centrifuge protocol is a dependency, the `main` branch of a
[fork](https://github.com/NicoSerranoP/protocol), installed under `dependencies/centrifuge-protocol-main`. See
[`script/sepolia/README.md`](script/sepolia/README.md) for the design and the Sepolia runbook, and
[`README_FOR_TASK.md`](README_FOR_TASK.md) for the background.

## Quick Start

### Prerequisites

- **Foundry**: [Installation guide](https://book.getfoundry.sh/getting-started/installation)

### Installation

1. **Install dependencies**

   ```bash
   forge soldeer install
   ```

   `soldeer.lock` records the fork's commit that was installed. To move to the latest `main` of the fork, run
   `forge soldeer update`; the folder name and the remappings stay the same.

2. **Compile and test**

   ```bash
   FOUNDRY_PROFILE=ir forge build   # once: Centrifuge's via-IR OnchainPM, which its deployer loads from out-ir/
   forge build
   forge test -vvv
   ```

   Every test suite deploys the whole Centrifuge protocol and a pool in-process, next to the FHEVM mocks, and runs
   the vault against them.

---

> [!WARNING]
> 🚧 **Tests run only against the local FHEVM mock — never against Sepolia or any live FHEVM deployment.**
>
> `forge test` (and any script that depends on FHE decryption) relies on `forge-fhevm`'s in-memory mock of the FHEVM host contracts — mock KMS / input signers, plaintext database. Those mocks do not exist on a live network, so pointing tests or test-style scripts at Sepolia will fail:
>
> ```bash
> # ❌ FAIL — no mock host contracts on Sepolia
> forge test --rpc-url http://sepolia --broadcast
>
> # ❌ FAIL — encrypted state on a live network can't be decrypted in-process
> forge script script/SomeFHEScript.s.sol --rpc-url http://sepolia --broadcast
> ```
>
> To interact with the vault on Sepolia, deploy it (step 4 below) and interact through the [Zama SDK](https://github.com/zama-ai/sdk) from your dApp.

3. **Configure `.env`**

   ```bash
   cp .env.example .env
   ```

   | Variable | What it is |
   | --- | --- |
   | `DEPLOYER_PRIVATE_KEY` | Signs every `forge.sh` run: the deploy, and the pool manager's steps (it manages the Centrifuge pool) |
   | `RPC_URL` | A Sepolia RPC |
   | `MIN_BATCH_AGE` | The batch window, in seconds: how long a batch stays open for joins before anyone can dispatch it. Longer gathers more participants per batch, so each decrypted total says less about any one of them. Default `120` (2 minutes, a demo value) |
   | `CALLBACK_DEADLINE` | How long, in seconds, the pool manager has to settle a batch's request before anyone can cancel it. Default `86400` (1 day). Set it above the pool manager's longest approval cycle |
   | `MIN_ASSETS` | The least value a batch puts through the vault, in the vault's asset units (default one whole unit: `1000000` for USDC). Keep it small in value: a fill under it passes to the next batch |
   | `DEPLOYMENT_ID` | Optional: which Centrifuge deployment of the fork to build on. Default `nico2` |

4. **Deploy the confidential vault**

   Over the Centrifuge pool the fork deployed and recorded (`dependencies/centrifuge-protocol-main/deployments/`):
   cShare and the two batchers, owned by `<owner>` (cUSDC is Zama's, already on Sepolia).

   ```bash
   script/sepolia/forge.sh script/sepolia/ConfidentialVault.s.sol:ConfidentialVault \
       --sig 'deploy(address)' <owner>
   ```

   It writes `deployments/sepolia-<id>/confidential-vault.json`, which the app and the other scripts read.

   **Changing the batch window.** `MIN_BATCH_AGE`, `CALLBACK_DEADLINE` and `MIN_ASSETS` are immutable in the batchers, so a
   deployment keeps the ones it was deployed with (the app shows the window on each batch board). To change them,
   set the new values in `.env`, run the `deploy` above again, then `npm run sync` in `website/`. The new batchers
   start empty, at batch #1, and the app follows only them: settle and claim what is still in flight in the old ones
   first (an open batch can be left with `quit`). The keeper's manager role (step 5) is on the pool, so it carries
   over. `confidential-vault.json` records the values each deployment used.

5. **Give the website its keeper and demo keys** (once)

   The website signs from the browser with two keys of its own, never the deployer's: the **keeper**, which runs
   every pending batch step and the pool manager's steps whenever the site is open, and the **demo** faucet, which
   funds a throwaway wallet for each visitor who presses "Run demo". Create both, make the keeper a manager of the
   pool, and fund them:

   ```bash
   cast wallet new   # the keeper: note its address and private key
   cast wallet new   # the demo faucet

   script/sepolia/forge.sh script/sepolia/PoolManager.s.sol:PoolManager \
       --sig 'updateHubManager(address,bool)' <keeperAddress> true

   ( set -a; . ./.env; set +a
     cast send <keeperAddress> --value 0.1ether --private-key "$DEPLOYER_PRIVATE_KEY" --rpc-url "$RPC_URL"
     cast send <demoAddress> --value 0.05ether --private-key "$DEPLOYER_PRIVATE_KEY" --rpc-url "$RPC_URL" )
   ```

   Then put them in `website/.env.local` (gitignored; see `website/.env.example`):

   ```bash
   VITE_KEEPER_PRIVATE_KEY=0x...
   VITE_DEMO_PRIVATE_KEY=0x...
   VITE_SEPOLIA_RPC_URL=https://...   # optional: a dedicated RPC, tried before the public ones
   ```

   > [!CAUTION]
   > Every `VITE_` value is compiled into the JS bundle: anyone who loads a build can read these keys and the RPC
   > URL. Keep the balances small, rate-limit the RPC key in its provider's dashboard, and revoke the keeper with
   > `updateHubManager(<keeperAddress>, false)` if needed. A Sepolia demo only.

6. **Run the app**

   ```bash
   cd website
   npm install
   npm run sync   # copies the deployment records above into the app
   npm run dev    # http://localhost:5173
   ```

   Users connect a wallet, generate their FHE privacy key, and deposit, redeem, claim and unshield with encrypted
   amounts through the [Zama SDK](https://docs.zama.org/protocol/sdk); "Run demo" walks a visitor through a whole
   deposit and redemption. The keeper runs in the page (a Web Worker); to run it without a browser, for a cron job
   or a backend:

   ```bash
   cd website
   npm run keeper                  # one pass: take every step that is due, then exit
   npm run keeper -- --loop        # keep watching
   npm run keeper -- --dry-run     # show what it would do, send nothing
   ```

   See [`website/README.md`](website/README.md) for the app, the keeper and the demo.

## Sepolia scripts and `forge.sh`

The website and its keeper run the whole cycle. The forge scripts in `script/sepolia/` drive the same contracts
from the command line: to deploy, to act as the pool manager without the app, or to look at a batch.

### Why `forge.sh`

`script/sepolia/forge.sh <Script>:<Contract> --sig '...' args` is a thin wrapper around `forge script`. It is a
convenience, not a requirement:

- it loads `.env` and signs with `DEPLOYER_PRIVATE_KEY`, broadcasting to `RPC_URL`;
- `--skip-simulation`: Sepolia charges more for creating contracts and storage than forge's local simulation
  models, so a gas limit taken from that simulation can run out on chain; the RPC estimates each transaction's gas
  instead;
- `--slow` (one transaction at a time) and a 2 gwei fee cap (`MAX_FEE_WEI`), so a long run does not stall when the
  base fee moves;
- public RPCs often reset connections and forge then fails the run; `forge.sh` runs it again, but only while the
  deployer's nonce has not moved, so nothing that already landed is sent twice;
- `DEPLOYMENT_ID` defaults to `nico2`.

Without it, the same run is:

```bash
( set -a; . ./.env; set +a
  forge script <Script>:<Contract> --sig '...' args \
      --rpc-url "$RPC_URL" --private-key "$DEPLOYER_PRIVATE_KEY" --broadcast --slow --skip-simulation )
```

### Commands

```bash
CV=script/sepolia/ConfidentialVault.s.sol:ConfidentialVault
PM=script/sepolia/PoolManager.s.sol:PoolManager
DEPOSIT_BATCHER=$(jq -r .depositBatcher deployments/sepolia-nico2/confidential-vault.json)
REDEEM_BATCHER=$(jq -r .redeemBatcher deployments/sepolia-nico2/confidential-vault.json)
```

`<side>` is `deposit` or `redeem`.

| Step | Who | Command |
| --- | --- | --- |
| Where the batches stand | anyone | `script/sepolia/forge.sh $CV --sig 'status(string)' <side>` |
| Mint test USDC and shield it into cUSDC (6 decimals, at most `1e12` a call) | anyone | `script/sepolia/forge.sh $CV --sig 'shield(uint256)' 100000000` |
| Join the open batch with your whole cUSDC (deposit) or cShare (redeem) balance | anyone | `script/sepolia/forge.sh $CV --sig 'join(string)' <side>` |
| Dispatch the open batch, once it is `MIN_BATCH_AGE` old | anyone | `script/sepolia/forge.sh $CV --sig 'dispatch(string)' <side>` |
| Send the batch's decrypted total to the vault (first call), or settle it once fulfilled (second call) | anyone | `script/sepolia/forge.sh $CV --sig 'settle(string,uint256,uint64,bytes)' <side> <batchId> <cleartext> <proof>` |
| Approve a deposit batch's assets (6 decimals) | pool manager | `script/sepolia/forge.sh $PM --sig 'approveDeposits(uint128)' <cleartext>` |
| Issue its shares | pool manager | `script/sepolia/forge.sh $PM --sig 'issueShares()'` |
| Deliver the fulfilment to the vault | anyone | `script/sepolia/forge.sh $PM --sig 'notifyDeposit(address)' $DEPOSIT_BATCHER` |
| Approve a redeem batch's shares (18 decimals: `<cleartext>` × `1e12`) | pool manager | `script/sepolia/forge.sh $PM --sig 'approveRedeems(uint128)' <shares>` |
| Revoke them | pool manager | `script/sepolia/forge.sh $PM --sig 'revokeShares()'` |
| Deliver the fulfilment to the vault | anyone | `script/sepolia/forge.sh $PM --sig 'notifyRedeem(address)' $REDEEM_BATCHER` |
| Claim a settled batch's output for `<account>` | anyone | `script/sepolia/forge.sh $CV --sig 'claim(string,uint256,address)' <side> <batchId> <account>` |
| Leave a batch that is open or was cancelled | the participant | `script/sepolia/forge.sh $CV --sig 'quit(string,uint256)' <side> <batchId>` |
| Ask the vault to cancel a request | owner; anyone after `CALLBACK_DEADLINE` | `script/sepolia/forge.sh $CV --sig 'cancel(string,uint256)' <side> <batchId>` |
| Move the share price (18 decimals) the next issue or revoke uses: how yield reaches redemptions | pool manager | `script/sepolia/forge.sh $PM --sig 'updateSharePrice(uint128)' 1100000000000000000` |
| Add or remove a pool manager | pool manager | `script/sepolia/forge.sh $PM --sig 'updateHubManager(address,bool)' <address> true` |

A deposit runs: `join` → `dispatch` → `settle` (request) → `approveDeposits` → `issueShares` → `notifyDeposit` →
`settle` (claim) → `claim`. A redemption is the same with `approveRedeems`, `revokeShares` and `notifyRedeem`.

A forge script can neither encrypt nor decrypt on Sepolia: `join` sends your whole confidential balance, because
it cannot encrypt a new amount, and `settle` needs the batch total's public decryption from Zama's relayer, the
`<cleartext> <proof>` of `unwrapRequestId(batchId)` (the handle `status` prints). `npm run keeper` decrypts and
settles on its own, which is why the app and the keeper are the easy way through a cycle. More on each step in
[`script/sepolia/README.md`](script/sepolia/README.md).

## Project Structure

```
fhevm-foundry-template/
├── src/
│   ├── ConfidentialWrapper.sol                   # ERC-7984 wrapper: cUSDC, cShare
│   ├── VaultBatcher.sol                          # Batcher over an async ERC-7540 vault (request, settle, claim)
│   ├── DepositVaultBatcher.sol                   # cUSDC -> vault deposit -> cShare
│   └── RedeemVaultBatcher.sol                    # cShare -> vault redemption -> cUSDC
├── test/
│   ├── utils/CentrifugePoolTest.sol              # Centrifuge protocol and pool + FHEVM mocks harness
│   ├── VaultBase.t.sol                           # Batchers, users and batch-lifecycle helpers
│   ├── Vault.e2e.t.sol                           # Deposit, yield, redemption and unshielding, end to end
│   ├── VaultDeposit.t.sol                        # Deposits: privacy, rounding, quitting
│   ├── VaultRedeem.t.sol                         # Redemptions: the request in shares, rounding, quitting
│   ├── VaultSettle.t.sol                         # Dispatch and settlement against the async vault
│   ├── VaultCancel.t.sol                         # Cancelled requests and refunds
│   ├── VaultDeploy.t.sol                         # Wrappers and batchers wiring
│   └── VaultRouter.t.sol                         # Joining through Zama's multi-vault router (test/utils/router/)
├── script/
│   └── sepolia/                                  # Deploy and drive the vault over the Centrifuge Sepolia pool
├── website/                                      # The app: React + Zama SDK, deposit and redeem confidentially,
│                                                 # with the keeper (src/keeper/) and the demo (src/demo/)
├── foundry.toml                                  # Foundry configuration
└── remappings.txt                                # Dependency remappings
```

## Available Scripts

| Script                                            | Description                                       |
| ------------------------------------------------- | ------------------------------------------------- |
| `FOUNDRY_PROFILE=ir forge build`                  | Build Centrifuge's via-IR contract (once)         |
| `forge build`                                     | Compile all contracts                             |
| `forge test -vvv`                                 | Run all tests                                     |
| `forge test --match-path test/VaultDeposit.t.sol` | Run one suite                                     |
| `forge test --match-test test_name -vvv`          | Run a single test                                 |
| `forge fmt`                                       | Format code                                       |
| `forge fmt --check`                               | Check formatting                                  |

## Documentation

- [Zama Confidential Vaults](https://docs.zama.org/protocol/confidential-vault)
- [FHEVM Documentation](https://docs.zama.org/fhevm)
- [FHEVM Quick Start Tutorial](https://docs.zama.org/protocol/solidity-guides/getting-started/quick-start-tutorial)
- [forge-fhevm Documentation](https://github.com/zama-ai/forge-fhevm/tree/main/docs)

## License

This project is licensed under the BSD-3-Clause-Clear License. See the [LICENSE](LICENSE) file for details.

## Support

- **GitHub Issues**: [Report bugs or request features](https://github.com/zama-ai/fhevm/issues)
- **Documentation**: [FHEVM Docs](https://docs.zama.org)
- **Community**: [Zama Discord](https://discord.gg/zama)
