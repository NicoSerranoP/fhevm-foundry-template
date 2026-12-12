# X-Ray Report

> Zama Confidential Vault over Centrifuge | 313 nSLOC | 94076d3 (`main`) + uncommitted working tree | Foundry | 10/12/26

---

## 1. Protocol Overview

**What it does:** Two batchers pool users' encrypted (FHE) deposits and act as the single controller of a Centrifuge async ERC-7540 vault, so the vault sees one investor and only batch totals are ever decrypted.

- **Users**: holders of Zama's cUSDC who want RWA-pool exposure without revealing amounts; redeemers holding cShare.
- **Core flow**: join with an encrypted amount → anyone dispatches after `MIN_BATCH_AGE` → KMS-decrypted total is requested at the vault → pool manager fulfils → second callback settles → anyone claims each user's encrypted share.
- **Key mechanism**: OpenZeppelin `BatcherConfidential` 0.5.3 state machine (Pending → Dispatched → Finalized/Canceled) with the vault's asynchrony inside `Dispatched`, one batch in flight per batcher, refunds at a public `refundRate` when the vault cancels part of a request.
- **Token model**: cUSDC (Zama's ERC-7984 wrapper of USDC, upgradeable, external) in / out; cShare (`ConfidentialWrapper`, ERC-7984 wrapper of the pool's 18-decimal share token at `rate() = 1e12`); USDC and share token move only inside a callback.
- **Admin model**: `Ownable` owner per batcher, only power is cancelling a request early; all parameters immutable; no pause, no upgrade.

For a visual overview of the protocol's architecture, see the [architecture diagram](architecture.svg).

### Contracts in Scope

| Subsystem | Key Contracts | nSLOC | Role |
|-----------|--------------|------:|------|
| Batchers | VaultBatcher, DepositVaultBatcher, RedeemVaultBatcher | 300 | Pool encrypted joins, request / settle / cancel at the async vault, pay outputs and refunds |
| Wrapper | ConfidentialWrapper | 13 | ERC-7984 wrapper used as cShare (and as both tokens in tests) |

### How It Fits Together

The core trick: the batcher turns many encrypted positions into one public vault request per batch, then prices each user's claim by a single public exchange rate applied homomorphically to their encrypted deposit.

### Join

```
User ─ cUSDC.confidentialTransferAndCall(batcher, enc, proof)
  └─ BatcherConfidential.onConfidentialTransferReceived()     *msg.sender must be fromToken*
       └─ _join(from, amount)                                  *FHESafeMath.tryIncrease: overflow joins 0*
Router ─ VaultBatcher.join(beneficiary, handle, "")             *empty proof: handle must be ACL-allowed to caller*
  ├─ fromToken.confidentialTransferFrom(router → batcher)       *batcher must be operator*
  └─ _join(beneficiary, transferred)                            *credits what moved, 0 if unpaid*
```

### Dispatch and request

```
Anyone ─ VaultBatcher.dispatchBatch()
  ├─ revert if batch N-1 Dispatched; require now ≥ openedAt + MIN_BATCH_AGE
  ├─ BatcherConfidential.dispatchBatch() → fromToken.unwrap(total)   *unwrapRequestId stored*
  └─ _openedAt[N+1] = now
Anyone ─ dispatchBatchCallback(N, cleartext, proof)                   *1st call*
  ├─ fromToken.finalizeUnwrap()  [catch → FHE.checkSignatures]       *underlying lands in batcher*
  └─ VaultBatcher._executeRoute()
       ├─ value < MIN_ASSETS → Cancel (rewrap, users quit)
       └─ _requestedAt[N] = now → DepositVaultBatcher._vaultRequest → VAULT.requestDeposit  → Partial
```

### Settlement (2nd callback, same KMS answer)

```
Anyone ─ dispatchBatchCallback(N, cleartext, proof)
  └─ VaultBatcher._executeRoute()  require pending == 0 && (claimable || cancelled)
       ├─ cancelled == 0        → _vaultClaim(maxMint)        → Complete: wrap toToken, fix exchangeRate
       ├─ cancelled ≥ requested → _vaultClaimCancel()         → Cancel: rewrap, users quit
       └─ part filled           → [pays? _vaultClaim] → _refundCancelled() sets refundRate
                                   → Complete, or refund-only (_refundOnly, Partial, dust stays at vault)
```

### Claim

```
Anyone ─ claim(N, account)
  ├─ refund-only ? require deposit initialized : BatcherConfidential._claim → toToken.confidentialTransfer(deposit · rate)
  └─ refundRate ≠ 0 && !_refunded → fromToken.confidentialTransfer(account, deposit · refundRate)
```

---

## 2. Threat & Trust Model

### Protocol Threat Profile

> Protocol classified as: **Yield Aggregator / Vault** with **Bridge** characteristics

The batchers wrap an ERC-7540 vault and distribute its output by exchange rate (vault signals: deposit/redeem requests, `maxMint`/`maxWithdraw`, `convertToAssets`); every value step is gated by wrap/unwrap with KMS-signed decryption proofs (lock-and-mint and proof-verification signals).

### Actors & Adversary Model

| Actor | Trust Level | Capabilities |
|-------|-------------|-------------|
| Owner (`Ownable`, per batcher) | Bounded (cancel only) | Instant `cancelRequest` of any requested batch, no deadline; single-step `transferOwnership` / `renounceOwnership`. Cannot move funds, pause, or change parameters. |
| Centrifuge pool manager (hub manager) | Trusted, off-contract | Approves, issues, revokes, sets share price, can force-cancel; decides every batch's fill and so its exchange rate. On the Sepolia demo its key also ships in the website bundle (per README step 5). |
| Anyone / keeper | Bounded (KMS proof, timing) | `dispatchBatch` after `MIN_BATCH_AGE`, both `dispatchBatchCallback` calls, `claim` for any account, `cancelRequest` after `CALLBACK_DEADLINE`. |
| Participant | Bounded (own deposit) | `join` (any beneficiary), transfer-and-call joins, `quit` a Pending / Canceled batch. |
| From-token contract | Trusted (code check) | Sole caller of `onConfidentialTransferReceived` (`BatcherConfidential.sol:267`). |
| Zama DAO (cUSDC proxy owner) | Trusted, external | Upgrade, pause, block addresses, add balance observers on cUSDC (per script/sepolia/README.md). |
| Zama KMS / relayer | Trusted, external | Signs the public decryption every settlement and unwrap relies on. |

**Adversary Ranking** (ordered by threat level for this protocol type, adjusted by git evidence):

1. **Malicious or compromised pool manager** — controls fill size, share price and timing of the batcher's single vault request, and so every batch's outcome.
2. **Liveness griefer** — dispatch and both callbacks are permissionless and one batch in flight gates each side, so a stuck batch halts the side.
3. **Privacy observer** — batch totals, exchange and refund rates, joiners and wrap/unwrap amounts are public; small batches leak individual amounts.
4. **Compromised Zama infrastructure** — cUSDC upgrade / pause / block or KMS failure stops unwraps, transfers and settlement.
5. **Direct-transfer donor** — batch pricing reads the batcher's whole to-token-underlying balance.

See [entry-points.md](entry-points.md) for the full permissionless entry point map.

### Trust Boundaries

- **Owner → batchers** — no timelock or multisig; the one instant power is early `cancelRequest` (`VaultBatcher.sol:209`), which forces a refund path on any live request.

- **Vault + pool manager → settlement** — the batcher accepts `pending`, `maxMint`/`maxWithdraw` and `claimableCancel*` as truth (`VaultBatcher.sol:318-320`); nothing bounds price or fill. Sepolia demo: hub-manager key is a `VITE_` value in the JS bundle.

- **KMS proof → `dispatchBatchCallback`** — cleartext accepted only through `finalizeUnwrap` or the `FHE.checkSignatures` fallback (`BatcherConfidential.sol:198-205`).

- **From-token → join hook** — `msg.sender == fromToken()` (`BatcherConfidential.sol:267`); `join` instead relies on FHE ACL plus operator approval (`VaultBatcher.sol:154-156`).

- **Zama cUSDC** — upgradeable proxy holding an unlimited USDC allowance from each batcher (`BatcherConfidential.sol:134-135`); outside this repo's control.

### Key Attack Surfaces

- **Settlement branch selection in `_executeRoute`** &nbsp;&#91;[I-10](invariants.md#i-10), [G-12](invariants.md#g-12), [G-13](invariants.md#g-13), [X-2](invariants.md#x-2), [X-3](invariants.md#x-3)&#93; — `VaultBatcher.sol:316-345` picks Complete / Cancel / pays / refund-only from three live vault reads; the `cancelled == 0` branch (322-324) skips the `_outputRate != 0` and `MIN_ASSETS` checks applied at 336. Worth tracing every pending/claimable/cancelled combination, including carried dust and extreme share prices.

- **One batch in flight per side** &nbsp;&#91;[I-4](invariants.md#i-4), [E-3](invariants.md#e-3), [G-2](invariants.md#g-2)&#93; — `dispatchBatch:123` waits on batch N-1; worth confirming every Dispatched batch has an exit (callback or `cancelRequest:205-213`), including a manager force-cancel queued behind a partial approval (script/sepolia/README.md "Limits").

- **Partial-cancel refund accounting** &nbsp;&#91;[I-7](invariants.md#i-7), [I-3](invariants.md#i-3), [E-1](invariants.md#e-1), [X-3](invariants.md#x-3)&#93; — `_refundCancelled:357-368` prices refunds on `cancelled` read before the claim, and `_claim:290-301` pays them from the from-token balance shared with the open batch and cancelled batches. Worth checking refunds stay within what the batch got back.

- **Refund-only state override** &nbsp;&#91;[I-2](invariants.md#i-2), [I-13](invariants.md#i-13), [I-14](invariants.md#i-14), [G-9](invariants.md#g-9)&#93; — `batchState:267-269` reports Finalized while the base storage says Dispatched with rate 0; `_claim:282-288` bypasses `super`. Worth checking every inherited reader of `exchangeRate` / `batchState`, and that the left-behind fill is priced into the next batch correctly.

- **Exchange rate from balanceOf** &nbsp;&#91;[I-8](invariants.md#i-8), [X-1](invariants.md#x-1)&#93; — `_outputRate:350-353` predicts, and `BatcherConfidential.sol:218-228` fixes, the rate from the batcher's whole to-token-underlying balance. Worth comparing prediction vs. actual for `mint` (deposit) and `withdraw` (redeem) and the effect of donations or dust.

- **`join` with an empty input proof** &nbsp;&#91;[G-5](invariants.md#g-5)&#93; — `VaultBatcher.sol:147-159` takes a bare handle and pulls from `msg.sender` via operator rights. Worth confirming the ACL checks stop use of another account's handle, and what `allowTransient(joined, msg.sender)` exposes.

- **Reused KMS answer across two callbacks** &nbsp;&#91;[G-17](invariants.md#g-17), [G-19](invariants.md#g-19)&#93; — the second call takes the `checkSignatures` fallback (`BatcherConfidential.sol:198-205`) and anyone can finalize the batcher's unwrap directly on the wrapper. Worth confirming the `Partial` balance check holds for both batchers' request and refund-only steps.

- **Redeem valuation by live share price** &nbsp;&#91;[I-9](invariants.md#i-9), [X-4](invariants.md#x-4)&#93; — `RedeemVaultBatcher._assetValue:64-66` uses `convertToAssets`, read at request (309) and again at settlement (336). Worth checking manager price moves between the two.

- **Owner and pool-manager powers** — owner cancels any request at any time (209); the pool manager sets fill and price with no on-chain bound; on Sepolia the manager key is public in the bundle.

### Protocol-Type Concerns

**As a Yield Aggregator / Vault:**
- Claims round down (`BatcherConfidential.sol:349-351`) at 9 rate decimals (`VaultBatcher.sol:273`) on 6-decimal wrappers; to-token dust below `rate()` carries into the next batch (`BatcherConfidential.sol:222`).
- 18-decimal shares wrap at `rate() = 1e12`: `amount * fromToken().rate()` (`VaultBatcher.sol:306`) and the `uint64` cap on wrapped output (`BatcherConfidential.sol:232`) bound batch size; wrapper capacity is the base contract's own warning (`BatcherConfidential.sol:36-38`).

**As a Bridge** *(proof-gated lock/unlock)*:
- Each batch has one `unwrapRequestId` that anyone may finalize on the wrapper, so the batcher's callback runs either branch of its try/catch (`BatcherConfidential.sol:197-205`).

### Temporal Risk Profile

**Deployment & Initialization:**
- `MIN_BATCH_AGE` (default 120 s, a demo value) and `CALLBACK_DEADLINE` come from env at deploy, are immutable, and are bounded only by `callbackDeadline_ != 0` (`VaultBatcher.sol:112`); see [I-15](invariants.md#i-15).
- Batch #1 opens in the constructor (`VaultBatcher.sol:117`); the first participant in an otherwise empty batch is revealed by its decrypted total.

**Market Stress:**
- A pool share-price collapse between request and settlement changes the redeem side's fill and `MIN_ASSETS` valuation; see the settlement-branch surface above.

### Composability & Dependency Risks

**Dependency Risk Map:**

> **Centrifuge async vault (ERC-7540, v3.3 fork)** — via `DepositVaultBatcher` / `RedeemVaultBatcher` `_vault*` hooks
> - Assumes: one request per controller (`REQUEST_ID = 0`); `maxMint` / `maxWithdraw` exactly claimable; `pending == 0` means final
> - Validates: `pending == 0 && (claimable != 0 || cancelled != 0)` only (`VaultBatcher.sol:320`)
> - Mutability: dependency tracks the fork's `main` branch (soldeer lock pins rev `284683c`); the deployed pool is governed by its hub managers
> - On failure: revert, batch stays Dispatched, side halted

> **Zama cUSDC** — from-token of deposits, to-token of redemptions
> - Assumes: OZ ≥ 0.4.0 wrapper semantics (`wrap`, `unwrap`, `finalizeUnwrap`, operator transfers); batcher never paused or blocked
> - Validates: ERC-165 interface and distinct underlyings (`BatcherConfidential.sol:120-128`); underlying = vault asset (`DepositVaultBatcher.sol:29`)
> - Mutability: upgradeable by Zama's protocol DAO; pausable; blocklist; observers
> - On failure: revert in dispatch, callback, claim and quit

> **Zama FHEVM host + KMS** — via `FHE` library (ACL, input verifier, `checkSignatures`)
> - Assumes: KMS signs the true cleartext of each batch total
> - Validates: signature check on every cleartext the batcher uses
> - Mutability: Zama-operated, configured by `ZamaEthereumConfig`
> - On failure: no settlement; deposits wait in Dispatched

> **Zama multi-vault router** — via `VaultBatcher.join`
> - Assumes: router passes handles it may use and grants the batcher transient access
> - Validates: FHE ACL in `fromExternal`, operator check in `confidentialTransferFrom`
> - Mutability: Zama-deployed; only reaches `join`
> - On failure: join credits 0 or reverts

**Token Assumptions** *(unvalidated only)*:
- Centrifuge share token (`freezeOnlyHook`): assumes the batcher is never frozen; a freeze blocks requests, claims and wraps on both sides.
- USDC: `MIN_ASSETS = 10 ** decimals()` read once at construction (`VaultBatcher.sol:116`).

---

## 3. Invariants

> ### 📋 Full invariant map: **[invariants.md](invariants.md)**
>
> A dedicated reference file contains the complete invariant analysis — do not look here for the catalog.
>
> - **19 Enforced Guards** (`G-1` … `G-19`) — per-call preconditions with `Check` / `Location` / `Purpose`
> - **16 Single-Contract Invariants** (`I-1` … `I-16`) — Conservation, Bound, Ratio, StateMachine, Temporal
> - **5 Cross-Contract Invariants** (`X-1` … `X-5`) — caller/callee pairs that cross scope boundaries
> - **3 Economic Invariants** (`E-1` … `E-3`) — higher-order properties deriving from `I-N` + `X-N`
>
> Every inferred block cites a concrete Δ-pair, guard-lift + write-sites, state edge, temporal predicate, or NatSpec quote. The **On-chain=No** blocks are the high-signal ones — each is simultaneously an invariant and a potential bug. Attack-surface bullets above cross-link directly into the relevant blocks (e.g. `[X-3]`, `[I-10]`).

---

## 4. Documentation Quality

| Aspect | Status | Notes |
|--------|--------|-------|
| README | Present | `README.md` (setup, commands), `website/README.md` |
| NatSpec | Thorough | `@notice` / `@dev` on every public function and internal hook (enumerator counted 4 files with NatSpec) |
| Spec/Whitepaper | Present | `script/sepolia/README.md` (design, privacy model, limits), `README_FOR_TASK.md` (background; deploy sections still `TODO`) |
| Inline Comments | Thorough | Settlement branches and rounding choices explained inline in `VaultBatcher._executeRoute` |

---

## 5. Test Analysis

| Metric | Value | Source |
|--------|-------|--------|
| Test files | 8 project suites (enumerator: 682, counting vendored `dependencies/`) | File scan (always reliable) |
| Test functions | 47 project tests (enumerator: 8429 with dependencies) | File scan (always reliable) |
| Line coverage | 46.25% (148/320) on `src/` | `forge coverage` |
| Branch coverage | 46.55% (27/58) on `src/` | `forge coverage` |

### Test Depth

| Category | Count | Contracts Covered |
|----------|-------|-------------------|
| Unit / integration | 47 | All batchers and the wrapper, each suite against an in-process Centrifuge pool and FHEVM mocks |
| Fork | 0 | none (router test runs Zama's verified router source locally) |
| Stateless Fuzz | 0 | none (enumerator's 207 are in dependencies) |
| Stateful Fuzz (Foundry) | 0 | none (enumerator's 2 are in dependencies) |
| Stateful Fuzz (Echidna) | 0 | none |
| Stateful Fuzz (Medusa) | 0 | none (enumerator's 170:1 are in dependencies) |
| Formal Verification (Certora) | 0 | none |
| Formal Verification (Halmos) | 0 | none |

### Gaps

- No stateful fuzzing of the settlement matrix (pending / claimable / cancelled, partial approvals, dust carry-over), the highest-branching logic in scope.
- No fuzz of refund and exchange-rate rounding across many participants.
- No formal verification; no fork test against the deployed Sepolia pool.

---

## 6. Developer & Git History

> Repo shape: normal_dev — 21 commits over 23 months, but the in-scope contracts arrived in 2 commits on 2026-12-10, with further uncommitted edits to all 4 files. Analyzed branch: `main` at `94076d3`.

### Contributors

| Author | Commits | Source Lines (+/-) | % of Source Changes |
|--------|--------:|--------------------|--------------------:|
| NicoSerranoP | 5 | +535 / -49 | 87.3% |
| Aurora Poppyseed | 9 | +46 / -17 | 7.5% |
| jatZama | 5 | +31 / -14 | 5.1% |
| poppyseeddev | 2 | +1 / -1 | 0.2% |

Every line in the current `src/` is NicoSerranoP's; the others' source lines were the template contracts since removed.

### Review & Process Signals

| Signal | Value | Assessment |
|--------|-------|------------|
| Unique contributors | 4 | Single developer for in-scope code |
| Merge commits | 1 of 21 (5%) | Little formal review |
| Repo age | 2024-12-31 → 2026-12-10 | 23 months (template history) |
| Recent source activity (30d) | 2 commits | Late burst: the whole vault |
| Test co-change rate | 66.7% | Co-modification of test files, not coverage |

### File Hotspots

| File | Modifications | Note |
|------|-------------:|------|
| src/VaultBatcher.sol | 2 | Holds all settlement logic |
| src/DepositVaultBatcher.sol | 2 | |
| src/RedeemVaultBatcher.sol | 2 | |
| src/ConfidentialWrapper.sol | 1 | |

### Security-Relevant Commits

**Score** = weighted sum of fix-like signals in a commit: message keywords (fix, bug, reentrancy, overflow...), diff patterns (deletes code, changes `require`/`assert`, touches access control or accounting), and change shape (focused = higher). **10+ warrants a manual diff.**

| SHA | Date | Subject | Score | Key Signal |
|-----|------|---------|------:|------------|
| 94076d3 | 2026-12-10 | fix(batcher): fix lint import errors | 15 | 3 src files, 6 security domains, no test change |
| bcdc7f9 | 2026-12-10 | feat(protocol): Zama confidential vault | 10 | 544 source lines, accounting + access control |
| 7522f82 | 2026-05-07 | feat: adds SECURITY.md | 8 | Security language, no source |
| 51c8720 | 2025-01-06 | feat: FFI for fhevmjs bindings | 7 | Template code, since removed |
| ff53ec8 | 2026-04-08 | fix: update docs links ... pragma | 6 | Template code, since removed |
| fa9ab6a | 2026-04-01 | Rewrite template using forge-fhevm (#1) | 6 | Template code, since removed |

### Dangerous Area Evolution

| Security Area | Commits | Key Files |
|--------------|--------:|-----------|
| fund_flows | 2 | VaultBatcher, DepositVaultBatcher, RedeemVaultBatcher |
| access_control | 2 | VaultBatcher |
| state_machines | 2 | VaultBatcher |
| oracle_price | 2 | VaultBatcher, RedeemVaultBatcher |
| signatures | 2 | VaultBatcher |
| liquidation | 2 | VaultBatcher (keyword match only) |

### Forked Dependencies

| Library | Path | Upstream | Status | Notes |
|---------|------|----------|--------|-------|
| centrifuge-protocol | `dependencies/centrifuge-protocol-main` | centrifuge/protocol | Soldeer git dependency on a fork's `main` | Lock pins rev `284683c`; `forge soldeer update` moves it |

### Security Observations

- **Single author** — 100% of in-scope lines by one developer (bcdc7f9, 94076d3).
- **Late burst** — all protocol code landed the same day, plus uncommitted edits to all 4 contracts.
- **Large commit** — bcdc7f9 adds 544 source lines at once.
- **Little review signal** — 1 merge commit in 21.
- **Fix-scored commit without test co-change** — 94076d3 (score 15) touched 3 sources and no test file.
- **Floating fork dependency** — Centrifuge tracked at the fork's `main`.

### Cross-Reference Synthesis

- **VaultBatcher.sol leads in churn and hosts 7 of 9 attack surfaces** → `_executeRoute`, `_refundCancelled`, `_claim`, `dispatchBatch` are the highest-leverage review.
- **All six dangerous areas changed in the same two same-day commits** → no evolution history to lean on; review as new code.
- **46.55% branch coverage and no fuzzing** + the 4-way settlement branch → [I-10](invariants.md#i-10) and [E-3](invariants.md#e-3) are the first fuzz targets.

---

## X-Ray Verdict

**FRAGILE** — Thorough NatSpec and design docs and a narrow owner role, but tests are unit/integration only (no fuzz, invariant or formal work) on code that landed in one late burst.

**Structural facts:**
1. 313 nSLOC across 4 contracts in 2 subsystems; nothing upgradeable in scope.
2. 47 project test functions in 8 suites; 0 fuzz, invariant or formal tests; `forge coverage` 46.25% lines / 46.55% branches on `src/`.
3. 100% of in-scope lines by one developer in 2 commits on 2026-12-10, plus uncommitted edits.
4. 9 state-changing entry points per batcher (6 permissionless, 1 token-gated hook, 2 owner); parameters immutable, no pause.
5. 4 trusted external dependencies: Centrifuge vault and hub, Zama cUSDC (upgradeable), Zama FHEVM host and KMS, Zama router.
