# Zama Confidential Vault over the Centrifuge Sepolia pool

The pool is the one the Centrifuge fork deployed and recorded
(`dependencies/centrifuge-protocol-2b960dc/deployments/sepolia-<id>/`): an async ERC-7540 vault over a mock USDC.
Its `VaultInvestor` is replaced by a Zama Confidential Vault, built the way Zama's Confidential Vaults are:

| Contract | Role |
|---|---|
| `ConfidentialWrapper` cUSDC | ERC-7984 wrapper of the pool's USDC: users shield USDC into an encrypted balance |
| `ConfidentialWrapper` cShare | ERC-7984 wrapper of the pool's share token (18 decimals, wrapped at `rate() = 1e12`) |
| `DepositVaultBatcher` | pools cUSDC, deposits the aggregate into the vault, distributes cShare |
| `RedeemVaultBatcher` | pools cShare, redeems the aggregate from the vault, distributes cUSDC |

Each batcher is the vault's controller and owner, so the vault sees one investor. Users join a batch with an
encrypted amount; only the batch aggregate is ever decrypted. ERC-7540's asynchrony lives inside a batch's
`Dispatched` state: the first `dispatchBatchCallback` sends the request, the pool manager fulfills it, and a second
`dispatchBatchCallback`, with the same KMS answer, claims it and finalizes the batch.

## What is public

Public: who joins and when, each batch's aggregate, its exchange and refund rates, and the amounts of `wrap` / `unwrap`
(shielding and unshielding). Encrypted: how much each user joined with, each claim, and every cUSDC and cShare
balance. A batch with a single participant reveals that participant's amount; `minBatchAge` keeps a batch open
long enough to gather more. Shielding an amount and joining with it right after links the two.

## Running

Everything goes through `forge.sh`, which reads `.env` (`DEPLOYER_PRIVATE_KEY`, `RPC_URL`) and signs with the
deployer key, with the fork's settings for Sepolia (`--skip-simulation`, a high fee cap, retries only while nothing
was sent; see the fork's `script/sepolia/README.md`). `DEPLOYMENT_ID` (default `nico2`) names the Centrifuge
deployment; this project records its own contracts in `deployments/sepolia-<id>/confidential-vault.json`.

```
script/sepolia/forge.sh script/sepolia/<File>:<Contract> --sig '...' args
```

`<side>` is `deposit` or `redeem`.

```
ConfidentialVault.s.sol:ConfidentialVault --sig 'deploy(address,uint256,uint256)' <owner> <minBatchAge> <callbackDeadline>   # once
ConfidentialVault.s.sol:ConfidentialVault --sig 'shield(uint256)' <usdc, 6 decimals>              # anyone
ConfidentialVault.s.sol:ConfidentialVault --sig 'join(string)' deposit                            # anyone
ConfidentialVault.s.sol:ConfidentialVault --sig 'dispatch(string)' deposit                        # anyone
    # relayer: publicDecrypt(unwrapRequestId(batchId)) -> <cleartext> <proof>
ConfidentialVault.s.sol:ConfidentialVault --sig 'settle(string,uint256,uint64,bytes)' deposit <batchId> <cleartext> <proof>
PoolManager.s.sol:PoolManager --sig 'approveDeposits(uint128)' <cleartext>                       # pool manager
PoolManager.s.sol:PoolManager --sig 'issueShares()'                                               # pool manager
PoolManager.s.sol:PoolManager --sig 'notifyDeposit(address)' <depositBatcher>                     # anyone
ConfidentialVault.s.sol:ConfidentialVault --sig 'settle(string,uint256,uint64,bytes)' deposit <batchId> <cleartext> <proof>
ConfidentialVault.s.sol:ConfidentialVault --sig 'claim(string,uint256,address)' deposit <batchId> <account>
```

The redemption is the same with `redeem`, the pool manager's `approveRedeems(<cleartext * 1e12>)` (shares, 18
decimals), `revokeShares()` and `notifyRedeem(<redeemBatcher>)`. `PoolManager.updateSharePrice(<price, 18
decimals>)` moves the share price the next issuance or revocation uses, which is how the pool's yield reaches
the redemption's exchange rate.

`status(string)` shows the open batch, the last dispatched one (its state, and the handle to publicly decrypt),
and where the vault stands for the batcher. `quit(string,uint256)` refunds a batch that is still open or was
cancelled; `cancel(string,uint256)` asks the vault to cancel a request its manager has not fulfilled: the owner at
any time, anyone once the request is `callbackDeadline` seconds old. Cancelling a request that was partly approved
still needs `notifyDeposit` / `notifyRedeem` (anyone) to bring both parts back, then `settle`.

### What a forge script cannot do on Sepolia

- **Decrypt.** `settle` takes the KMS's public decryption of the batch's `unwrapRequestId`: its cleartext and proof,
  from the relayer (Zama SDK `publicDecrypt`). The same pair serves both `settle` calls.
- **Encrypt.** `join` sends the signer's whole confidential balance, a handle the signer may already use. The app
  encrypts any amount with the Zama SDK and calls `confidentialTransferAndCall(batcher, encryptedAmount,
  inputProof, "")` on the batcher's from-token (cUSDC to deposit, cShare to redeem).

## Limits

- One batch is in flight at a time: the vault keeps one request per controller, so a batch is dispatched only once
  the previous one settled.
- A batch settles once nothing of its request is pending at the vault. Fulfilled whole (approvals can span
  epochs), it finalizes; cancelled whole, it is cancelled and users `quit` with their deposits. Partly fulfilled
  and partly cancelled, it finalizes and every `claim` pays the fulfilled fraction in the to-token and refunds
  the rest in the from-token, at the batch's public `refundRate`.
- `minAssets`, one whole unit of the vault's asset (1 USDC): a batch worth less (a redemption valued at the
  vault's share price) is cancelled at the first `settle` instead of requested, and its users `quit`. A
  cancelled request the vault filled for less settles refund-only: its exchange rate is 0, `claim` pays only
  the refund, and the filled dust stays claimable at the vault, where the next batch to settle claims it with its
  own output. Both keep the vault's rounding from leaving a batch with no exchange rate to settle at.
- The cancel deadline helps only against a manager who leaves the request pending. A manager who approves part
  of it and never issues the shares (or revokes them) leaves a cancel queued behind that approval. With hub and
  spoke on one chain, a manager force-cancel queued behind an approval blocks the request in Centrifuge v3.3
  until the manager approves the rest: the vault rejects the cancellation the batcher did not ask for, and the
  hub rejects the batcher's own (`test_managerForceCancel_queuedBehindAnApprovalWaitsForTheRest`).
