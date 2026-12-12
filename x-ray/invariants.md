# Invariant Map

> Zama Confidential Vault over Centrifuge | 19 guards | 24 inferred | 9 not enforced on-chain

Line numbers refer to the working tree (uncommitted edits on top of `94076d3`). `BatcherConfidential` is OpenZeppelin Confidential Contracts 0.5.3 (`dependencies/@openzeppelin-confidential-contracts-0.5.3/contracts/finance/BatcherConfidential.sol`), out of scope but the base every batcher path runs through; its guards are listed where in-scope logic depends on them.

---

## 1. Enforced Guards (Reference)

Per-call preconditions. Heading IDs below (`G-N`) are anchor targets from x-ray.md attack surfaces.

#### G-1
`require(callbackDeadline_ != 0, InvalidCallbackDeadline())` · `VaultBatcher.sol:112` · Keeps a request from being cancelable by anyone in the same block it was sent; the only bound on the cancel window (no minimum beyond 1 second).

#### G-2
`if (batchId > 1 && batchState(batchId - 1) == BatchState.Dispatched) revert BatchInFlight(batchId - 1)` · `VaultBatcher.sol:123` · Mirrors the vault's one-request-per-controller model: a second request would merge into the first at the vault and break per-batch settlement.

#### G-3
`require(block.timestamp >= readyAt, BatchTooYoung(batchId, readyAt))` · `VaultBatcher.sol:126` · Enforces the privacy window: a batch gathers participants for `MIN_BATCH_AGE` before its aggregate can be decrypted.

#### G-4
`require(FHE.isInitialized(totalDeposits(batchId)), EmptyBatch(batchId))` · `VaultBatcher.sol:127` · Stops dispatching (and blocking the side on) a batch nobody joined; an encrypted-zero join still passes.

#### G-5
`require(beneficiary != address(0), InvalidBeneficiary())` · `VaultBatcher.sol:152` · Prevents crediting a deposit to an address that can never claim or quit it.

#### G-6
`_validateStateBitmap(batchId, _encodeStateBitmap(BatchState.Dispatched))` · `VaultBatcher.sol:206` · Cancel is only meaningful while the batch's request is live at the vault.

#### G-7
`require(requested(batchId), NotRequested(batchId))` · `VaultBatcher.sol:207` · A dispatched batch whose first callback has not run has nothing at the vault to cancel.

#### G-8
`require(msg.sender == owner() || block.timestamp >= cancelableAt_, CancelTooEarly(batchId, cancelableAt_))` · `VaultBatcher.sol:209` · Gives the pool manager `CALLBACK_DEADLINE` to settle before anyone may pull the request; the owner bypasses it.

#### G-9
`require(FHE.isInitialized(deposit), ZeroDeposits(batchId, account))` · `VaultBatcher.sol:285` · Refund-only claims skip `super._claim`, so this re-applies its non-participant check.

#### G-10
`if (refundRate_ == 0 || _refunded[batchId][account]) return sent;` · `VaultBatcher.sol:291` · Pays a partly-cancelled batch's refund at most once per account, since `super._claim` lets a claim repeat.

#### G-11
`if (_assetValue(underlyingAmount) < MIN_ASSETS) return ExecuteOutcome.Cancel;` · `VaultBatcher.sol:309` · Keeps dust batches out of the vault, where rounding could leave them with no output to settle on.

#### G-12
`require(_vaultPending() == 0 && (claimable != 0 || cancelled != 0), RequestNotSettled(batchId))` · `VaultBatcher.sol:320` · Settles only once the vault has fully processed the request (nothing pending, something to collect).

#### G-13
`bool pays = _assetValue(underlyingAmount - cancelled) >= MIN_ASSETS && _outputRate(amount, claimable) != 0;` · `VaultBatcher.sol:336` · Decides whether a partly filled batch can fix a nonzero exchange rate or must go refund-only (branch guard, not a revert).

#### G-14
`if (wrapped == 0) return;` · `VaultBatcher.sol:362` · Avoids wrapping zero and setting a zero refund rate when the cancelled part is below one wrapped unit.

#### G-15
`require(wrapper.underlying() == expected, TokenMismatch(expected, wrapper.underlying()))` · `VaultBatcher.sol:372` (called from `DepositVaultBatcher.sol:29-30`, `RedeemVaultBatcher.sol:27-28`) · Wires each wrapper to the vault's asset / share token so unwrapped amounts are what the vault takes and returns.

#### G-16
`require(msg.sender == address(fromToken()), Unauthorized())` · `BatcherConfidential.sol:267` (inherited) · Only the from-token may credit a join through the ERC-7984 transfer-and-call hook.

#### G-17
`_validateStateBitmap(batchId, _encodeStateBitmap(BatchState.Dispatched))` · `BatcherConfidential.sol:194` (inherited) · `dispatchBatchCallback` runs only on a Dispatched batch; `VaultBatcher.batchState` (`:267-269`) makes refund-only batches fail it.

#### G-18
`require(exchangeRate_ != 0 && wrappedAmount <= type(uint64).max, InvalidExchangeRate(...))` · `BatcherConfidential.sol:231-234` (inherited) · A Complete outcome must price the batch at a nonzero rate whose outputs fit `uint64`.

#### G-19
`require(IERC20(toToken().underlying()).balanceOf(address(this)) == beforeUnderlyingToTokenBalance, IntermediateStepToTokenBalanceChanged(batchId))` · `BatcherConfidential.sol:246-249` (inherited) · A `Partial` step (the request, and the refund-only settlement) must not move the to-token underlying, which would mis-price the next batch.

---

## 2. Inferred Invariants (Single-Contract)

Inferred invariants are derived from structural analysis of the source code. Each block below cites one of five extraction methods in its `Derivation` field:

- **Δ-pair (delta-pair) analysis** — two or more storage variables in the same function body that change by equal-and-opposite amounts (e.g. `totalSupply += x` paired with `balances[to] += x`), implying a conservation law like `A == Σ B[key]` or `A + B = const`.

- **Guard lift** — a `require` / `if-revert` on a storage variable, promoted from a per-call precondition to a global property by checking that *every* other write site of that variable enforces an equivalent guard. If any write site lacks it, the lifted invariant is On-chain=**No** (and a candidate bug).

- **State-machine edge** — a storage variable that transitions through discrete values via patterns like `require(state == A); state = B`, with no reverse path. Captures one-shot latches (`setStrategy`) and lifecycle machines (`Pending → Claimable → Claimed`).

- **Temporal predicate** — a check tied to `block.timestamp`, `block.number`, or a stored duration/deadline variable (e.g. `require(block.timestamp < deadline)`).

- **NatSpec-stated global property** — a developer-asserted invariant in a NatSpec `@invariant` tag or inline comment (e.g. *"totalSupply always equals Σ balances"*). Routed directly to this section and then confirmed or contradicted by the structural scan.

Each block is classified into one of five **categories** by shape: `Conservation` · `Bound` · `Ratio` · `StateMachine` · `Temporal`. Category definitions at the end of §2.

---

#### I-1

`StateMachine` · On-chain: **Yes**

> `_requestedAt[batchId]` is a one-shot latch: 0 until the batch's first settling callback, then a fixed nonzero timestamp. A batch is requested from the vault at most once.

**Derivation** — edge: `!requested(batchId)@VaultBatcher.sol:308 → _requestedAt[batchId] = block.timestamp@:310`; the only write site of `_requestedAt` (grep over `src/`).

**If violated** — a second `_vaultRequest` for the same batch would add to the vault's single pending request and double-count the aggregate.

---

#### I-2

`StateMachine` · On-chain: **Yes**

> `_refundOnly[batchId]` goes false → true once and never back; once true, `batchState` is Finalized for good.

**Derivation** — edge: `_refundOnly[batchId] = true@VaultBatcher.sol:343` (only write site) read at `:268` and `:282`; `dispatchBatchCallback` then fails G-17, so `_executeRoute` cannot run again for the batch.

**If violated** — a refund-only batch could re-enter settlement and claim the dust fill left at the vault for the next batch.

---

#### I-3

`StateMachine` · On-chain: **Yes**

> `_refunded[batchId][account]` goes false → true at most once; each account's refund on a batch is paid once.

**Derivation** — edge: `_refunded[batchId][account] == false@VaultBatcher.sol:291 → true@:293`; only write site.

**If violated** — repeatable claims (which `super._claim` allows when the output transfer is zero) would drain the from-token balance.

---

#### I-4

`StateMachine` · On-chain: **Yes**

> At most one batch per batcher is in `Dispatched` state at any time.

**Derivation** — guard-lift: `if (batchId > 1 && batchState(batchId - 1) == BatchState.Dispatched) revert` (`VaultBatcher.sol:123`). Write sites creating a Dispatched batch: only `BatcherConfidential.dispatchBatch` (`:167-182`, sets `unwrapRequestId`), reachable only through `VaultBatcher.dispatchBatch` (`:130`) since it is overridden. Batch ids are sequential (`_getAndIncreaseBatchId`, `BatcherConfidential.sol:468-470`), so the check on `batchId - 1` covers all earlier batches by induction.

**If violated** — two batches would share the vault's single request (`REQUEST_ID = 0`, `VaultBatcher.sol:49`) and settle on each other's fills.

---

#### I-5

`Temporal` · On-chain: **Yes**

> Every batch is open for at least `MIN_BATCH_AGE` before dispatch: `block.timestamp >= _openedAt[batchId] + MIN_BATCH_AGE`.

**Derivation** — temporal: `require(block.timestamp >= readyAt, ...)` (`VaultBatcher.sol:126`) with `readyAt = _openedAt[batchId] + MIN_BATCH_AGE` (`:217`). Write sites of `_openedAt`: constructor `:117` (batch 1) and `:131` (batch N+1, written after dispatching N). Every batch id gets an `_openedAt`.

**If violated** — aggregates would be decrypted with fewer participants, weakening the privacy the window buys.

---

#### I-6

`Temporal` · On-chain: **Yes**

> A non-owner can cancel batch N's request only at or after `_requestedAt[N] + CALLBACK_DEADLINE`.

**Derivation** — temporal: `require(msg.sender == owner() || block.timestamp >= cancelableAt_, ...)` (`VaultBatcher.sol:209`), `cancelableAt` at `:241-244`; `_requestedAt` written once (I-1), `CALLBACK_DEADLINE` immutable and nonzero (G-1).

**If violated** — anyone could cancel a request the manager is about to fulfil.

---

#### I-7

`Ratio` · On-chain: **Yes**

> `refundRate[N] = floor(floor(cancelled / fromRate) · 10^9 / amount)`, and each account's refund is `floor(deposit · refundRate / 10^9)`; so Σ refunds ≤ `wrapped` for the batch.

**Derivation** — NatSpec: `VaultBatcher.sol:356` — *"Both the rate and each refund round down, so refunds never reach into other batches' deposits."* Formula at `:360-366` (`cancelled` read at `:319`, before `_vaultClaimCancel` at `:358`); per-claim refund at `:295-297`. Σ deposits = `amount` relies on BatcherConfidential's `_join`/`_quit` keeping `totalDeposits == Σ deposits` (`BatcherConfidential.sol:410-421`, `:388-396`). Write site of `_refundRate`: only `:366`.

**If violated** — refunds would be paid out of the open batch's deposits or a cancelled batch's rewrapped funds held in the same from-token balance.

---

#### I-8

`Ratio` · On-chain: **Yes**

> `_outputRate(amount, claimable) = mulDiv((balanceOf(toUnderlying) + claimable) / toRate, 10^9, amount)` is computed with the same formula BatcherConfidential uses to fix the exchange rate after the claim.

**Derivation** — formula at `VaultBatcher.sol:350-353` vs `BatcherConfidential.sol:218-228` (`wrappedAmount = swappedAmount / rate; mulDiv(wrappedAmount, 10^exchangeRateDecimals, unwrapAmountCleartext)`). The snapshot is taken before `_vaultClaim` (`:337`); it equals the post-claim rate only if the claim delivers exactly `claimable` (X-1).

**If violated** — a batch judged able to pay could revert `InvalidExchangeRate` (G-18) at finalization.

---

#### I-9

`Bound` · On-chain: **Yes**

> Every request sent to the vault is worth at least `MIN_ASSETS` (one whole unit of the vault's asset), valued by `_assetValue` at request time.

**Derivation** — guard-lift: `if (_assetValue(underlyingAmount) < MIN_ASSETS) return ExecuteOutcome.Cancel;` (`VaultBatcher.sol:309`). The only `_vaultRequest` call site is `:311`, right after the guard.

**If violated** — dust requests could fill to zero output and have no exchange rate to settle on.

---

#### I-10

`Bound` · On-chain: **No**

> Every batch that settles with output (`Complete`) has a fill that yields a nonzero exchange rate.

**Derivation** — guard-lift: `_outputRate(amount, claimable) != 0` and `_assetValue(underlyingAmount - cancelled) >= MIN_ASSETS` are checked only on the partly-cancelled branch (`VaultBatcher.sol:336`). The fully-filled branch `if (cancelled == 0) { _vaultClaim(claimable); return ExecuteOutcome.Complete; }` (`:322-324`) checks neither; it relies on I-9 having held at request time and on the vault's fill price since then. G-12 also requires `claimable != 0` there, so a fill worth zero output leaves the batch in `RequestNotSettled`.

**If violated** — a fully filled batch whose fill prices to a zero rate reverts in `dispatchBatchCallback` (G-18) or never passes G-12, and stays Dispatched; by I-4 that blocks every later batch on the side.

---

#### I-11

`Temporal` · On-chain: **Yes**

> `batchCallbackDeadline(N) = requestedAt − dispatchedAt + CALLBACK_DEADLINE` once requested, else `CALLBACK_DEADLINE`.

**Derivation** — temporal: `:248-251`; `_dispatchedAt` written only at `:129` (before `super.dispatchBatch()`), `_requestedAt` only at `:310`, which runs after dispatch (requires Dispatched via G-17), so the subtraction cannot underflow.

**If violated** — off-chain readers (Zama's SDK) would show a wrong cancel time.

---

#### I-12

`Bound` · On-chain: **Yes**

> `MIN_BATCH_AGE`, `CALLBACK_DEADLINE`, `MIN_ASSETS` and `VAULT` are fixed for the batcher's lifetime.

**Derivation** — guard-lift: immutables assigned once in the constructor (`VaultBatcher.sol:113-116`); no setters (grep over `src/`).

**If violated** — n/a (no write path). Changing the window requires a redeploy.

---

#### I-13

`Conservation` · On-chain: **Yes**

> Refund-only settlement moves nothing of the to-token underlying: the fill stays claimable at the vault and is counted in the next settling batch's `claimable`.

**Derivation** — NatSpec: `VaultBatcher.sol:341-342` — *"Refund-only: the fill stays claimable at the vault for the next batch that settles."* Structural: refund-only path calls `_refundCancelled` (`:338`, which only touches the from-token underlying) and returns `Partial` (`:345`), which G-19 checks for a zero Δ of the to-token underlying.

**If violated** — the next batch would be priced on output that is not there.

---

#### I-14

`Conservation` · On-chain: **No**

> A refund-only batch's account deposits are never zeroed; only `_refunded` stops a repeat payment.

**Derivation** — Δ-pair (negative): `_claim` refund-only branch (`VaultBatcher.sol:282-285`) skips `super._claim`, the only writer of `deposits[account]` on claim (`BatcherConfidential.sol:361`), so `Δ(deposits[account]) = 0` while `Δ(fromToken balance) = −refund` (`:299`).

**If violated** — not an invariant break today (I-3 guards the refund), but any future code reading `deposits` as "unclaimed" on refund-only batches would see stale values.

---

#### I-15

`Bound` · On-chain: **No**

> No batch is cancelable by anyone before its manager had a real chance to act: `CALLBACK_DEADLINE` is "long enough".

**Derivation** — guard-lift: `require(callbackDeadline_ != 0, ...)` (`VaultBatcher.sol:112`) is the only bound; the deploy script reads `CALLBACK_DEADLINE` from env (`script/sepolia/ConfidentialVault.s.sol`), so 1 second passes. `MIN_BATCH_AGE` has no bound at all (0 is accepted).

**If violated** — anyone can cancel each request almost immediately, and a zero window lets one participant's amount be decrypted alone.

---

#### I-16

`Conservation` · On-chain: **Yes**

> A cancelled request returns the whole aggregate before the batch is cancelled: the Cancel outcome from settlement is taken only when `cancelled >= underlyingAmount`.

**Derivation** — guard: `if (cancelled >= underlyingAmount) { _vaultClaimCancel(); return ExecuteOutcome.Cancel; }` (`VaultBatcher.sol:326-331`); BatcherConfidential then rewraps exactly `unwrapAmountCleartext * fromToken().rate()` (`BatcherConfidential.sol:241`).

**If violated** — the rewrap would pull from-token underlying the batcher does not hold (revert) or from other batches.

---

**Categories:**
- **Conservation**: Two or more storage variables change by equal-and-opposite amounts in the same function body. Pattern: `Δ(A) = +x, Δ(B) = -x` → `A + B = const`.
- **Bound**: A guard on a storage variable, *lifted to a global property* and enforced across every write site of that variable. Pattern: `require(x <= MAX)` enforced at every writer of `x` → `x ∈ [0, MAX]` globally. On-chain=**No** if any write site lacks the equivalent guard — that unguarded path is a potential bug. Per-call guards with no global implication stay in §1 and are NOT promoted here.
- **Ratio**: A storage variable is defined as a formula of other storage variables. Pattern: `withdrawAmount = totalBalance * shares / totalSupply`.
- **StateMachine**: A storage variable transitions through discrete values with guards preventing reversal. Pattern: `require(state == A); state = B`.
- **Temporal**: A condition depends on `block.timestamp`, `block.number`, or a duration/deadline variable.

---

## 3. Inferred Invariants (Cross-Contract)

Trust assumptions that span contract boundaries. Each block cites both caller-side and callee-side code (VaultBatcher's abstract hooks and their two implementations, all in scope).

---

#### X-1

On-chain: **No**

> `_vaultClaim(amount)` lands exactly `amount` of the to-token underlying in the batcher.

**Caller side** — `VaultBatcher.sol:337` / `:323` — claims `claimable` after pricing it with `_outputRate` (`:350-353`); NatSpec `:381-382`: *"exactly that much lands in this contract"*.

**Callee side** — `DepositVaultBatcher.sol:47-49` (`VAULT.mint(shares, this, this)`) and `RedeemVaultBatcher.sol:44-46` (`VAULT.withdraw(assets, this, this)`); nothing checks the received amount.

**If violated** — the rate fixed by BatcherConfidential differs from the one predicted; a short delivery can make it 0 (G-18 revert, batch stuck per I-10).

---

#### X-2

On-chain: **No**

> `_vaultClaimable()` is exactly what `_vaultClaim` can pay, and `_vaultPending() == 0` means no further fulfilment or cancel will arrive for the request.

**Caller side** — `VaultBatcher.sol:318-320` (settlement gate G-12) and `:336` (refund-only decision).

**Callee side** — `DepositVaultBatcher.sol:55-61` (`pendingDepositRequest`, `maxMint`), `RedeemVaultBatcher.sol:52-58` (`pendingRedeemRequest`, `maxWithdraw`); values come from the vault and the pool manager's actions.

**If violated** — settlement could run while part of the request is still in flight, or `claimable` could include value that is not this batch's to price on.

---

#### X-3

On-chain: **No**

> `_vaultClaimableCancel()` equals what `_vaultClaimCancel()` returns, in the from-token underlying.

**Caller side** — `VaultBatcher.sol:319` reads `cancelled`; `:326-331` (full cancel, then rewrap of the whole aggregate) and `:358-363` (wraps `floor(cancelled / rate) · rate` after claiming) assume the claim returned at least that much.

**Callee side** — `DepositVaultBatcher.sol:51-53, 63-65` (`claimCancelDepositRequest`, `claimableCancelDepositRequest`), `RedeemVaultBatcher.sol:48-50, 60-62` (`claimCancelRedeemRequest`, `claimableCancelRedeemRequest`).

**If violated** — the wrap pulls underlying the batcher does not hold for this batch (revert, or reaches into other balances).

---

#### X-4

On-chain: **No**

> `_assetValue(x)` is the vault-asset value of `x` input tokens: identity for deposits, `convertToAssets` for redemptions.

**Caller side** — `VaultBatcher.sol:309` (request floor) and `:336` (pays decision).

**Callee side** — `DepositVaultBatcher.sol:67-69` (pure identity), `RedeemVaultBatcher.sol:64-66` (`VAULT.convertToAssets(shares)`, a manager-set price).

**If violated** — the redeem side's `MIN_ASSETS` floor moves with the share price between request and settlement.

---

#### X-5

On-chain: **Yes**

> Each wrapper wraps the token the vault takes / returns on its side.

**Caller side** — `DepositVaultBatcher.sol:29-30`, `RedeemVaultBatcher.sol:27-28` call `_checkUnderlying` in the constructor.

**Callee side** — `VaultBatcher.sol:371-373` (G-15).

**If violated** — n/a (constructor revert).

---

## 4. Economic Invariants

Higher-order properties derived from combinations of §2 and §3 invariants. Every block traces back to concrete invariant IDs.

---

#### E-1

On-chain: **No**

> Refunds on a partly cancelled batch never exceed what the vault returned for that batch.

**Follows from** — `I-7` + `I-3` + `X-3`

**If violated** — refunds come out of other batches' from-token holdings.

---

#### E-2

On-chain: **Yes**

> The batcher has at most one request at the vault, and each batch requests at most once.

**Follows from** — `I-1` + `I-4`

**If violated** — fills could not be attributed to one batch.

---

#### E-3

On-chain: **No**

> Every dispatched batch eventually leaves Dispatched (Finalized or Canceled), so the side cannot halt.

**Follows from** — `I-4` + `I-10` + `X-2` + `I-6`

**If violated** — users of the stuck batch cannot claim or quit, and no later batch can be dispatched.
