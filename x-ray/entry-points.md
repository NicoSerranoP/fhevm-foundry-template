# Entry Point Map

> Zama Confidential Vault over Centrifuge | 25 entry points | 20 permissionless | 3 role-gated | 2 admin-only

Counts: 9 per batcher (`DepositVaultBatcher` and `RedeemVaultBatcher` share them through `VaultBatcher` and OpenZeppelin's `BatcherConfidential` 0.5.3) plus 16 on `ConfidentialWrapper` (cShare), all inherited unmodified from OpenZeppelin's `ERC7984ERC20Wrapper` / `ERC7984` 0.5.3. The grep scan missed `VaultBatcher.join` (its visibility sits on its own line); it was added by reading the code.

---

## Protocol Flow Paths

### Setup (Deployer)

`ConfidentialWrapper(cShare)` → `DepositVaultBatcher(vault, cUSDC, cShare, MIN_BATCH_AGE, CALLBACK_DEADLINE, owner)` → `RedeemVaultBatcher(vault, cShare, cUSDC, ...)`  ◄── batch #1 opens at deploy (`_openedAt[1]`)

### Deposit side (cUSDC → cShare)

`USDC.approve` → `cUSDC.wrap()` → `cUSDC.confidentialTransferAndCall(batcher)` → `onConfidentialTransferReceived()`
   or `cUSDC.setOperator(batcher)` → `VaultBatcher.join()`  (Zama router path)
→ [MIN_BATCH_AGE passes] ◄── previous batch not Dispatched
→ `dispatchBatch()` → [KMS public decryption of `unwrapRequestId`]
→ `dispatchBatchCallback()` #1 ◄── value ≥ MIN_ASSETS, else Canceled
      ├─→ `cancelRequest()`  ◄── owner any time, anyone after CALLBACK_DEADLINE
      └─→ [manager approve + issue on the hub; `notifyDeposit` at the vault]
→ `dispatchBatchCallback()` #2 (same proof) ◄── vault pending == 0
      ├─→ Finalized → `claim()` (cShare, plus a cUSDC refund if partly cancelled)
      ├─→ Finalized refund-only → `claim()` (refund only)
      └─→ Canceled → `quit()`

### Redeem side (cShare → cUSDC)

`[deposit claim above]` → `cShare.confidentialTransferAndCall(redeemBatcher)` → same chain with `requestRedeem`, manager approve + revoke, `notifyRedeem`, then `claim()` (cUSDC) → `cUSDC.unwrap()` → `cUSDC.finalizeUnwrap()` ◄── KMS proof

### Leaving an open batch

`[join above]` → `quit()`  ◄── batch still Pending (or Canceled)

---

## Permissionless

### `VaultBatcher.join()`

| Aspect | Detail |
|--------|--------|
| Visibility | external, nonReentrant |
| Caller | Zama multi-vault router, or any holder of from-token that made the batcher an operator |
| Parameters | beneficiary (user-controlled), encryptedAmount (user-controlled handle), inputProof (user-controlled; empty = handle must be ACL-allowed to caller) |
| Call chain | `→ FHE.fromExternal() → FHE.allowTransient(fromToken) → fromToken.confidentialTransferFrom(msg.sender → batcher) → BatcherConfidential._join()` |
| State modified | `_batches[current].totalDeposits`, `_batches[current].deposits[beneficiary]` |
| Value flow | Tokens: caller → batcher (encrypted; 0 if unpaid) |
| Reentrancy guard | yes |

### `BatcherConfidential.quit()` (inherited)

| Aspect | Detail |
|--------|--------|
| Visibility | public, nonReentrant |
| Caller | Participant (`msg.sender` is the account) |
| Parameters | batchId (user-controlled) |
| Call chain | `→ _quit() → _validateStateBitmap(Pending \| Canceled) → fromToken.confidentialTransfer(account, deposit)` |
| State modified | `_batches[batchId].totalDeposits`, `_batches[batchId].deposits[msg.sender]` |
| Value flow | Tokens: batcher → participant |
| Reentrancy guard | yes |

### `BatcherConfidential.claim()` (inherited, overridden `_claim`)

| Aspect | Detail |
|--------|--------|
| Visibility | public, nonReentrant |
| Caller | Anyone (output always goes to `account`) |
| Parameters | batchId (user-controlled), account (user-controlled) |
| Call chain | `→ VaultBatcher._claim() → [refund-only ? require deposit : BatcherConfidential._claim() → toToken.confidentialTransfer(account)] → [refundRate ≠ 0 && !refunded] fromToken.confidentialTransfer(account, refund)` |
| State modified | `_batches[batchId].deposits[account]` (non-refund-only), `_refunded[batchId][account]` |
| Value flow | Tokens: batcher → account (toToken output and/or fromToken refund) |
| Reentrancy guard | yes |

### `BatcherConfidential.dispatchBatchCallback()` (inherited, overridden `_executeRoute`)

| Aspect | Detail |
|--------|--------|
| Visibility | public, nonReentrant |
| Caller | Anyone / keeper |
| Parameters | batchId (user-controlled), unwrapAmountCleartext (keeper-provided, KMS-signed), decryptionProof (keeper-provided, KMS-signed) |
| Call chain | `→ fromToken.finalizeUnwrap() [catch → FHE.checkSignatures()] → VaultBatcher._executeRoute() → {Deposit,Redeem}VaultBatcher._vaultRequest / _vaultClaim / _vaultClaimCancel → Centrifuge vault` then `toToken.wrap()` (Complete) or `fromToken.wrap()` (Cancel / refund) |
| State modified | `_requestedAt`, `_refundRate`, `_refundOnly`; inherited `exchangeRate`, `canceled` |
| Value flow | Underlying: wrapper → batcher → vault (request); vault → batcher → wrapper (claim / cancel) |
| Reentrancy guard | yes |

### `VaultBatcher.dispatchBatch()`

| Aspect | Detail |
|--------|--------|
| Visibility | public |
| Caller | Anyone / keeper |
| Parameters | none |
| Call chain | `→ batchState(batchId − 1) → BatcherConfidential.dispatchBatch() → fromToken.unwrap(this, this, totalDeposits)` |
| State modified | `_dispatchedAt[batchId]`, `_openedAt[batchId + 1]`; inherited `_currentBatchId`, `_batches[batchId].unwrapRequestId` |
| Value flow | Encrypted from-token burned into an unwrap request |
| Reentrancy guard | no |

### `VaultBatcher.cancelRequest()`

| Aspect | Detail |
|--------|--------|
| Visibility | external, nonReentrant |
| Caller | Owner any time; anyone from `cancelableAt(batchId)` |
| Parameters | batchId (user-controlled) |
| Call chain | `→ _validateStateBitmap(Dispatched) → requested() → {Deposit,Redeem}VaultBatcher._vaultCancel() → VAULT.cancelDepositRequest / cancelRedeemRequest(0, this)` |
| State modified | none in the batcher (vault-side cancel state) |
| Value flow | None (the vault returns funds later, collected by `dispatchBatchCallback`) |
| Reentrancy guard | yes |

### `ConfidentialWrapper` (cShare) — inherited OpenZeppelin ERC-7984 functions

Unmodified OpenZeppelin 0.5.3 code; listed for completeness.

| Function | Parameters | Call chain / effect | Value flow |
|----------|------------|---------------------|------------|
| `wrap(to, amount)` | to, amount (user-controlled) | `safeTransferFrom(underlying)` → `_mint(to, amount / rate)` | underlying in, cToken minted |
| `unwrap(from, to, euint64)` | from, to, amount handle (ACL-checked) | `_unwrap` → burn, unwrap request | cToken burned |
| `unwrap(from, to, externalEuint64, proof)` | user-controlled + input proof | `_unwrap` → burn, unwrap request | cToken burned |
| `finalizeUnwrap(id, cleartext, proof)` | keeper-provided, KMS-signed | `FHE.checkSignatures` → `safeTransfer(underlying, requester, cleartext · rate)` | underlying out to requester |
| `confidentialTransfer` ×2 | to, amount (+ proof) | `_transfer` | cToken moves |
| `confidentialTransferFrom` ×2 | from, to, amount (+ proof); operator only | `_transfer` | cToken moves |
| `confidentialTransferAndCall` ×2 | to, amount (+ proof), data | `_transfer` → `onConfidentialTransferReceived` (batcher join) | cToken moves |
| `confidentialTransferFromAndCall` ×2 | operator variant | as above | cToken moves |
| `setOperator(operator, until)` | user-controlled | `_operators[msg.sender][operator]` | none |
| `requestDiscloseEncryptedAmount(handle)` | ACL-checked handle | `FHE.makePubliclyDecryptable` | none |
| `discloseEncryptedAmount(handle, cleartext, proof)` | KMS-signed | `FHE.checkSignatures` → event | none |

---

## Role-Gated

### from-token contract (cUSDC on the deposit side, cShare on the redeem side)

#### `BatcherConfidential.onConfidentialTransferReceived()` (inherited)

| Aspect | Detail |
|--------|--------|
| Visibility | external, `require(msg.sender == address(fromToken()))` |
| Caller | From-token, during a user's `confidentialTransferAndCall(batcher, ...)` |
| Parameters | operator (ignored), from (protocol-derived: token's sender), amount (protocol-derived handle), data (ignored) |
| Call chain | `→ BatcherConfidential._join(from, amount)` |
| State modified | `_batches[current].totalDeposits`, `_batches[current].deposits[from]` |
| Value flow | Tokens already moved in by the from-token |
| Reentrancy guard | no |

### underlying ERC-20 (ERC-1363)

#### `ConfidentialWrapper.onTransferReceived()` (inherited)

| Aspect | Detail |
|--------|--------|
| Visibility | public, `require(underlying() == msg.sender)` |
| Caller | The share token, on an ERC-1363 `transferAndCall` |
| Parameters | from (protocol-derived), amount (protocol-derived), data (user-controlled recipient) |
| Call chain | `→ _mint(to, amount / rate) → safeTransfer(excess → from)` |
| State modified | ERC-7984 balances, total supply |
| Value flow | underlying in, cToken minted, excess refunded |
| Reentrancy guard | no |

### Owner (early cancel)

`VaultBatcher.cancelRequest()` before `cancelableAt` — see the permissionless entry above; the owner skips the deadline (`VaultBatcher.sol:209`).

---

## Admin-Only

| Contract | Function | Parameters | State Modified |
|----------|----------|------------|----------------|
| `VaultBatcher` (both) | `transferOwnership(newOwner)` | newOwner | `Ownable._owner` (single-step) |
| `VaultBatcher` (both) | `renounceOwnership()` | — | `Ownable._owner = 0`; early cancel no longer possible |
