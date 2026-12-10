# Zama Confidential Vault over a Centrifuge RWA pool

A Zama Confidential Vault over a Centrifuge RWA pool (an async ERC-7540 vault), built with Foundry on the FHEVM
protocol by Zama: users deposit and redeem with encrypted amounts through batchers that act as the vault's single
investor. The Centrifuge protocol is a dependency, a [fork](https://github.com/NicoSerranoP/protocol) pinned in
`foundry.toml`. See [`script/sepolia/README.md`](script/sepolia/README.md) for the design and the Sepolia runbook,
and [`README_FOR_TASK.md`](README_FOR_TASK.md) for the background.

## Quick Start

### Prerequisites

- **Foundry**: [Installation guide](https://book.getfoundry.sh/getting-started/installation)

### Installation

1. **Install dependencies**

   ```bash
   forge soldeer install
   ```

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
> To interact with the vault on Sepolia, deploy it (step 3 below) and interact through the [Zama SDK](https://github.com/zama-ai/sdk) from your dApp.

3. **Deploy to Sepolia Testnet**

   Over the Centrifuge pool the fork deployed and recorded (`DEPLOYMENT_ID`, default `nico2`):

   ```bash
   cp .env.example .env
   # Edit .env with your deployer key and RPC URL

   script/sepolia/forge.sh script/sepolia/ConfidentialVault.s.sol:ConfidentialVault \
       --sig 'deploy(address,uint256,uint256)' <owner> <minBatchAge> <callbackDeadline>
   ```

   The rest of the cycle (shield, join, dispatch, settle, the pool manager's steps, claim) is in
   [`script/sepolia/README.md`](script/sepolia/README.md).

4. **Run the app**

   ```bash
   cd website
   npm install
   npm run sync   # copies the deployment records above into the app
   npm run dev
   ```

   Users connect a wallet, generate their FHE privacy key, and deposit, redeem, claim and unshield with
   encrypted amounts through the [Zama SDK](https://docs.zama.org/protocol/sdk). See
   [`website/README.md`](website/README.md).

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
│   └── VaultDeploy.t.sol                         # Wrappers and batchers wiring
├── script/
│   └── sepolia/                                  # Deploy and drive the vault over the Centrifuge Sepolia pool
├── website/                                      # The app: React + Zama SDK, deposit and redeem confidentially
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
