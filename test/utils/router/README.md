# Zama's multi-vault router, as a test fixture

A byte-for-byte copy of the verified source of `VaultBatcherConfidentialRouter`, Zama's multi-vault router on
Sepolia: `VAULT_BATCHER_ROUTER` in [Zama's protocol registry](https://github.com/zama-ai/protocol-registry)
(`testnet.json`), at `0xD5BBFF95F3401aeC3B111664F6b72EdAe73814e8`. It was taken from
[Sourcify](https://sourcify.dev/server/v2/contract/11155111/0xD5BBFF95F3401aeC3B111664F6b72EdAe73814e8?fields=sources),
where it is verified as `src/VaultBatcherConfidentialRouter.sol` and its three interfaces under `src/interfaces/`.
It is licensed BSD-3-Clause-Clear, as its headers state.

It is here only so that `test/VaultRouter.t.sol` can join this project's batchers through the router's own code, the
way Zama's vault SDK does for a vault group. Nothing in `src/` or `script/` imports it. The deployed router was built
against `@fhevm/solidity` 0.13.0; here it compiles against this project's 0.11.1. Both use the same `verifyInput` call
and the same Sepolia FHEVM addresses (ACL, coprocessor and KMS verifier).

To check that the copy still matches the deployed source:

```
curl -s 'https://sourcify.dev/server/v2/contract/11155111/0xD5BBFF95F3401aeC3B111664F6b72EdAe73814e8?fields=sources' \
  | jq -r '.sources["src/VaultBatcherConfidentialRouter.sol"].content' \
  | diff - test/utils/router/VaultBatcherConfidentialRouter.sol
```
