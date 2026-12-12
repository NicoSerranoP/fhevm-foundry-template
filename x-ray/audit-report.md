# 🔐 Security Review — fhevm-foundry-template

---

## Scope

|  |  |
| --- | --- |
| **Mode** | default |
| **Files reviewed** | `./src/DepositVaultBatcher.sol` · `./src/RedeemVaultBatcher.sol` · `./src/VaultBatcher.sol`<br>`./src/ConfidentialWrapper.sol` · `./script/sepolia/IMintableERC20.sol` · `./script/sepolia/PoolManager.s.sol`<br>`./script/sepolia/CentrifugeContext.sol` · `./script/sepolia/ConfidentialVault.s.sol` |
| **Confidence threshold (1-100)** | 75 |
| **Passes** | 3 |
| **Memory** | 0 records before this scan · 30 after · `e3d7b48` |

---

## Findings

[90] **1. A foreign vault request turns a filled batch into a Canceled batch**

`VaultBatcher._executeRoute` · Confidence: 90 · seen in 3/3 runs · NEW

**Description**
Any caller adds a vault request for the batcher and cancels it after the deadline, so the cancelled amount reaches the batch amount, the filled batch settles Canceled, and the next batch takes its fill.

**Fix (Option A — allow-and-handle: count the cancel only up to the batch's own request)**:

```diff
-        if (cancelled >= underlyingAmount) {
+        // the batch's own unfilled part only; the rest of `cancelled` is a foreign request
+        if (filled == 0 && cancelled >= underlyingAmount) {
-        _refundCancelled(batchId, amount, cancelled);
+        _refundCancelled(batchId, amount, Math.min(cancelled, underlyingAmount));
```

**Fix (Option B — validate: enter the Cancel branch only when claimable is no more than the recorded dust)**:

```diff
+        // record the claimable dust each refund-only batch leaves at the vault
-        if (cancelled >= underlyingAmount) {
+        if (claimable <= _recordedDust && cancelled >= underlyingAmount) {
```

---

[90] **2. The redeem fill check uses the current share price**

`VaultBatcher._executeRoute` · Confidence: 90 · seen in 3/3 runs · NEW

**Description**
After a share price markdown, any caller settles a split redeem batch, the fill check values the filled shares at the new price, and the batch becomes refund-only, so the next batch takes the assets that the vault already owes.

**Fix**

```diff
-        bool pays = _assetValue(underlyingAmount - cancelled) >= MIN_ASSETS && _outputRate(amount, claimable) != 0;
+        // RedeemVaultBatcher: the assets the vault pays (maxWithdraw), fixed at revocation
+        bool pays = _fillValue(claimable) >= MIN_ASSETS && _outputRate(amount, claimable) != 0;
```

---

[85] **3. A 1-wei foreign vault request blocks the settlement of a batch**

`VaultBatcher._executeRoute` · Confidence: 85 · seen in 3/3 runs · NEW

**Description**
Any caller adds a 1-wei vault request with the batcher as controller after the approval, so the vault pending stays above zero and every settle call reverts until a cancel, and the caller can add it again after each cancel.

**Fix (Option A — allow-and-handle: settle when the fill and the cancel cover the batch)**:

```diff
-        require(_vaultPending() == 0 && (claimable != 0 || cancelled != 0), RequestNotSettled(batchId));
+        // record the batch's own amount; settle when the vault filled or cancelled at least that much
+        require(_vaultPending() == 0 || _vaultFilled() + cancelled >= underlyingAmount, RequestNotSettled(batchId));
```

**Fix (Option B — restrict: let anyone cancel at once when output is waiting)**:

```diff
-        if (msg.sender != owner()) require(block.timestamp >= cancelableAt_, CancelTooEarly(batchId, cancelableAt_));
+        bool waiting = _vaultClaimable() != 0 || _vaultClaimableCancel() != 0;
+        if (msg.sender != owner() && !waiting) require(block.timestamp >= cancelableAt_, CancelTooEarly(batchId, cancelableAt_));
```

---

[80] **4. cShare transfers skip the share transfer hook**

`ConfidentialWrapper.wrap` · Confidence: 80 · seen in 3/3 runs · NEW

**Description**
cShare transfers run no share-token hook, so a frozen holder moves pool exposure with `confidentialTransfer` to a clean address, which unwraps it, or redeems it through `RedeemVaultBatcher`.

**Fix**

```diff
+    function _update(address from, address to, euint64 amount) internal override returns (euint64) {
+        require(IShareToken(address(underlying())).checkTransferRestriction(from, to, 0), TransferRestricted(from, to));
+        return super._update(from, to, amount);
+    }
```

---

[80] **5. Donated tokens make the exchange rate overflow**

`VaultBatcher._executeRoute` · Confidence: 80 · seen in 2/3 runs · NEW

**Description**
Any caller sends free Sepolia mock USDC to the redeem batcher after a fill, so the Complete branch prices the whole balance, the uint64 exchange rate overflows on every settle call, and the batch has no exit.

**Fix**

```diff
+        // before _vaultClaim in the paying branches: the rate prices only the vault payment
+        uint256 stray = IERC20(toToken().underlying()).balanceOf(address(this));
+        if (stray >= toToken().rate()) IERC20(toToken().underlying()).safeTransfer(owner(), stray);
         _vaultClaim(claimable);
```

---

[80] **6. The minimum batch value is one whole asset unit**

`VaultBatcher._executeRoute` · Confidence: 80 · seen in 2/3 runs · NEW

**Description**
`MIN_ASSETS` is `10 ** decimals`, so on a WETH or WBTC vault a split fill worth up to one whole unit settles refund-only, and the next batch takes it. The deployed USDC vault loses at most 1 USDC.

**Fix**

```diff
-        MIN_ASSETS = 10 ** IERC20Metadata(vault_.asset()).decimals();
+        require(minAssets_ != 0, InvalidMinAssets());
+        MIN_ASSETS = minAssets_; // a constructor argument, sized by value
```

---

[80] **7. A fill that pays zero output blocks the batcher**

`VaultBatcher._executeRoute` · Confidence: 80 · seen in 3/3 runs · NEW

**Description**
When the vault revokes a redeem request at a zero price, or fills a batch for less than one output unit, nothing is pending, claimable or cancelled, so every settle call and every cancel reverts and no later batch can dispatch.

**Fix**

```diff
-        require(_vaultPending() == 0 && (claimable != 0 || cancelled != 0), RequestNotSettled(batchId));
+        require(_vaultPending() == 0, RequestNotSettled(batchId));
-        if (cancelled == 0) {
+        if (cancelled == 0 && _outputRate(amount, claimable) != 0) {
             _vaultClaim(claimable);
             return ExecuteOutcome.Complete;
         }
+        // otherwise refund-only: the batch is Finalized with an exchange rate of 0
```

---

[80] **8. A batch that sat empty is dispatched right after its first join**

`VaultBatcher.dispatchBatch` · Confidence: 80 · seen in 2/3 runs · NEW

**Description**
The batch age counts from the previous dispatch, so after an idle period any caller (or the website keeper) dispatches a batch with one depositor in the block of the join, and the public decryption of the total shows that depositor's exact amount. A zero join can start a window early, no minimum depositor count exists, and the constructor accepts a `minBatchAge` of 0.

**Fix (Option A — allow-and-handle: start the window at the first join)**:

```diff
+    function _join(address to, euint64 amount) internal override returns (euint64) {
+        uint256 batchId = currentBatchId();
+        if (!FHE.isInitialized(totalDeposits(batchId))) _openedAt[batchId] = block.timestamp;
+        return super._join(to, amount);
+    }
```

**Fix (Option B — restrict: require a minimum count of distinct depositors, or a keeper-only dispatch)**:

```diff
+        require(_depositors[batchId] >= MIN_DEPOSITORS, TooFewDepositors(batchId));
```

---

[75] **9. The browser keeper key is a pool manager**

`PoolManager.updateHubManager` · Confidence: 75 · seen in 2/3 runs · NEW

**Description**
The script makes the website keeper key, which `VITE_` inlines into the public bundle, a hub manager, so any visitor can set prices, add or remove managers and withdraw the escrowed USDC. The pool holds mock tokens.

**Fix**

```diff
+        // never grant manager rights to a VITE_ key: run the keeper server-side with a non-bundled key,
+        // or limit the key with a hub policy; document that a manager can add and remove managers
```

---

[75] **10. A batch has no exit when its first vault request reverts**

`VaultBatcher._executeRoute` · Confidence: 75 · seen in 3/3 runs · NEW

**Description**
If the vault rejects the first request (a frozen or lapsed batcher, an unlinked vault), the dispatched batch has no request, so `cancelRequest`, `quit` and the next `dispatchBatch` all revert.

**Fix (Option A — allow-and-handle: cancel the batch before its request)**:

```diff
-        require(requested(batchId), NotRequested(batchId));
+        if (!requested(batchId)) {
+            // owner at any time, anyone CALLBACK_DEADLINE after the dispatch: the next callback returns Cancel
+            _cancelBeforeRequest[batchId] = true;
+            return;
+        }
```

**Fix (Option B — allow-and-handle: catch the failed request)**:

```diff
-        _vaultRequest(underlyingAmount);
+        try this.vaultRequest(underlyingAmount) {} catch { return ExecuteOutcome.Cancel; }
```

---

[75] **11. The batcher reads a masked zero from the vault as a real zero**

`VaultBatcher._executeRoute` · Confidence: 75 · seen in 3/3 runs · NEW

**Description**
When the batcher's FullRestrictions membership expires, the vault masks `maxMint` (deposit) or `claimableCancelRedeemRequest` (redeem) to zero but not the other view, so any caller settles the batch on the wrong split and the next batch takes the hidden part.

**Fix**

```diff
+        // revert while the vault holds part of what it owes behind the share hook
+        require(_vaultCanClaim(), RequestNotSettled(batchId));
```

---

[75] **12. A public cancel lets a competing investor take the batch's share of an epoch**

`VaultBatcher.cancelRequest` · Confidence: 75 · seen in 1/3 runs · NEW

**Description**
After `callbackDeadline`, any investor in the same pool cancels the batcher's pending request, so the hub splits the next approval over a smaller total and the competitor takes the batch's pro-rata share.

**Fix (Option A — restrict: size the deadline above the pool's longest settlement cycle)**:

```diff
+        // deploy with CALLBACK_DEADLINE longer than the pool manager's approval cycle; document it
```

**Fix (Option B — restrict: only the owner cancels until a longer public deadline)**:

```diff
-        if (msg.sender != owner()) {
+        if (msg.sender != owner() && block.timestamp < cancelableAt(batchId) + PUBLIC_GRACE) {
```

---

Findings List

| # | Confidence | Title |
|---|---|---|
| 1 | [90] | A foreign vault request turns a filled batch into a Canceled batch |
| 2 | [90] | The redeem fill check uses the current share price |
| 3 | [85] | A 1-wei foreign vault request blocks the settlement of a batch |
| 4 | [80] | cShare transfers skip the share transfer hook |
| 5 | [80] | Donated tokens make the exchange rate overflow |
| 6 | [80] | The minimum batch value is one whole asset unit |
| 7 | [80] | A fill that pays zero output blocks the batcher |
| 8 | [80] | A batch that sat empty is dispatched right after its first join |
| 9 | [75] | The browser keeper key is a pool manager |
| 10 | [75] | A batch has no exit when its first vault request reverts |
| 11 | [75] | The batcher reads a masked zero from the vault as a real zero |
| 12 | [75] | A public cancel lets a competing investor take the batch's share of an epoch |

---

## Leads

_Vulnerability trails with concrete code smells where the full exploit path could not be completed in one analysis pass. These are not false positives — they are high-signal leads for manual review. Not scored._

- **A donation can push a wrapper over its supply cap** — `ConfidentialWrapper.wrap` · seen in 1/3 runs · NEW — Code smells: `_checkConfidentialTotalSupply` compares the underlying balance with uint64 max; a donation raises it — Every wrap would revert. The cost is very high.
- **The second callback needs unwrapAmount after finalizeUnwrap** — `DepositVaultBatcher._executeRoute` · seen in 1/3 runs · NEW — Code smells: the base catch branch calls `fromToken().unwrapAmount(id)` after `finalizeUnwrap` — Two agents read Zama's live cUSDC implementation and found OZ semantics; no test forks Sepolia.
- **The batcher trusts the upgradeable cUSDC** — `DepositVaultBatcher.constructor` · seen in 1/3 runs · NEW — Code smells: Zama's DAO owns the cUSDC proxy; the rewrap and refund code assume exact wrap and unwrap amounts — A future wrap or unwrap fee would break the accounting. The current implementation has no fee.
- **The redeem fill value uses the current share price** — `RedeemVaultBatcher._assetValue` · seen in 1/3 runs · NEW — Code smells: `convertToAssets` at the current price; `maxWithdraw` fixed at revocation — The redeem batcher values a fill at the current price, so a price drop after the revoke sends the payout to the next batch. The loss is large only after a near-total write-down.
- **A zero-asset redeem fill leaves nothing to settle** — `RedeemVaultBatcher._vaultClaimable` · seen in 3/3 runs · NEW — Code smells: a revoke at price 0 leaves `maxWithdraw`, pending and the cancelled amount at 0; `cancelRedeemRequest` reverts `NoPendingRequest` — A redeem batch that the vault fills for 0 assets makes every settle call and every cancel revert. The trigger is a write-down by the manager.
- **The refund flag is set before the refund transfer** — `VaultBatcher._claim` · seen in 3/3 runs · NEW — Code smells: `_refunded` is set before `confidentialTransfer`; an ERC-7984 transfer moves zero on a low balance — Refunds round down within what was wrapped, so we found no state where the balance runs short.
- **A refund-only claim returns an empty handle** — `VaultBatcher._claim` · seen in 2/3 runs · NEW — Code smells: the refund-only branch skips `super._claim`, returns an uninitialized handle and emits no `Claimed` event — Integrators see no payout for a refund that the claim paid.
- **Leftover fromToken underlying is never swept** — `VaultBatcher._executeRoute` · seen in 1/3 runs · NEW — Code smells: `cancelled % 1e12` share wei and a foreign cancel's excess stay in the batcher — The amount is small unless a foreign request inflates it.
- **A refund below one cShare unit sets no refund rate** — `VaultBatcher._refundCancelled` · seen in 2/3 runs · NEW — Code smells: `if (wrapped == 0) return;` leaves `_refundRate` at 0 while the batch is refund-only — On the redeem side a cancel below 1e12 share wei refunds nothing. The loss is dust.
- **batchCallbackDeadline reports a cancel time that cancelRequest refuses** — `VaultBatcher.batchCallbackDeadline` · seen in 2/3 runs · NEW — Code smells: the view returns `CALLBACK_DEADLINE` when `_requestedAt == 0`; `cancelRequest` reverts `NotRequested` — Integrators read a cancel time that does not exist for an unrequested batch.
- **The redeem cancel needs a valid membership** — `VaultBatcher.cancelRequest` · seen in 2/3 runs · NEW — Code smells: under FullRestrictions `cancelRedeemRequest` and `claimCancelRedeemRequest` check the batcher's membership — A lapsed membership closes the redeem cancel exit. We did not find a complete fix inside the batcher.
- **A cancel queued behind an approval waits for issuance** — `VaultBatcher.cancelRequest` · seen in 2/3 runs · NEW — Code smells: after an approval, the hub only queues the cancel; `notifyDeposit` reverts `IssuanceRequired` until the manager issues; a second cancel reverts `CancellationIsPending` — A manager who approves and never issues keeps the batch locked. The website keeper key, a pool manager key in the browser bundle, is a possible unprivileged path; we did not test it.
- **An unrequested batch cannot be cancelled** — `VaultBatcher.cancelRequest` · seen in 3/3 runs · NEW — Code smells: `cancelRequest` requires `requested(batchId)`; `batchCallbackDeadline` still reports a cancel time — The SDK shows a cancel time that `cancelRequest` refuses for a batch that the vault never received.
- **The constructor accepts a minBatchAge of zero** — `VaultBatcher.constructor` · seen in 1/3 runs · NEW — Code smells: only `callbackDeadline_ != 0` is checked; Zama's interface has `InvalidMinBatchAge` — With age 0 anyone dispatches a batch with one participant at once. The default script value is 120 seconds.
- **The base callback treats any finalizeUnwrap revert as already finalized** — `VaultBatcher.dispatchBatchCallback` · seen in 1/3 runs · NEW — Code smells: `BatcherConfidential` wraps `finalizeUnwrap` in try/catch and checks only the signature; Zama's cUSDC reverts when paused or when the batcher is denied — The callback then runs on the underlying the batcher already holds. We found no path where the batcher holds the missing tokens.
- **A batch that decrypts to zero calls wrap with zero** — `VaultBatcher.dispatchBatch` · seen in 2/3 runs · NEW — Code smells: `dispatchBatch` checks only `isInitialized`; the Cancel branch calls `fromToken().wrap(this, 0)` — We did not check that Zama's Sepolia cUSDC accepts a zero wrap.
- **join keeps the tokens when the credit fails** — `VaultBatcher.join` · seen in 3/3 runs · NEW — Code smells: `confidentialTransferFrom` runs before `_join`; a failed `tryIncrease` credits an encrypted zero — Two agents showed that the wrapper caps its supply at uint64, so the batch total cannot overflow. We found no input that reaches this.
- **No third-party refund for a Canceled batch** — `VaultBatcher.quit` · seen in 1/3 runs · NEW — Code smells: `quit` pays only `msg.sender`; `join(beneficiary, ...)` can credit a contract; Zama's interface declares `recover(batchId, account)` — A contract beneficiary with no `quit` call path cannot recover its deposit.

---

> ⚠️ This review was performed by an AI assistant. AI analysis can never verify the complete absence of vulnerabilities and no guarantee of security is given. Team security reviews, bug bounty programs, and on-chain monitoring are strongly recommended. For a consultation regarding your projects' security, visit [https://www.pashov.com](https://www.pashov.com)
