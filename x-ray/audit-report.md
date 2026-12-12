# 🔐 Security Review — fhevm-foundry-template

Reviewed at `e3d7b48` · `src/*Batcher.sol`, `ConfidentialWrapper.sol`, `script/sepolia/*` · confidence ≥ 75 · 3 passes.
Status checked against the working tree (uncommitted); `forge test`: 67 pass, 0 fail.

**Legend:** ✅ fixed · ⚠️ partly / documented only

---

## Findings

| # | Conf. | Finding | Status | How it was resolved |
|---|---|---|---|---|
| 1 | 90 | A foreign vault request turns a filled batch into a Canceled batch | ✅ Fixed | Fill measured as growth since the batch's request; refund capped at the batch's own amount |
| 2 | 90 | Redeem fill check uses the current share price | ✅ Fixed | `_fillValue` prices the fill at the price the vault used |
| 3 | 85 | A 1-wei foreign request blocks settlement | ✅ Fixed | Batch settles once fill + cancel cover its own request |
| 4 | 80 | cShare transfers skip the share transfer hook | ✅ Fixed | New `ConfidentialShareWrapper` checks `checkTransferRestriction` on every move |
| 5 | 80 | Donated tokens overflow the exchange rate | ✅ Fixed | Excess that would overflow goes to the owner; rate prices the vault payment |
| 6 | 80 | Minimum batch value is one whole asset unit | ✅ Fixed | `minAssets` is a nonzero constructor argument |
| 7 | 80 | A zero-output fill blocks the batcher | ✅ Fixed | Zero-rate fill settles as refund-only |
| 8 | 80 | An empty batch is dispatched right after its first join | ✅ Fixed | Window starts at first join; `minBatchAge` of 0 rejected |
| 9 | 75 | Browser keeper key is a pool manager | ⚠️ Documented only | Warning in `.env.example`; Node keeper accepts a non-bundled `KEEPER_PRIVATE_KEY`. Acceptable only because the pool is mock |
| 10 | 75 | No exit when the first vault request reverts | ✅ Fixed | `cancelRequest` works on an unrequested batch |
| 11 | 75 | Masked zero from the vault read as a real zero | ✅ Fixed | `_vaultHeld()` blocks settlement while the vault holds part back |
| 12 | 75 | Public cancel lets a competing investor take the epoch | ⚠️ Documented only | Public cancel after `callbackDeadline` kept by design; size the deadline above the pool's approval cycle |

## Leads

Fixed: constructor accepts `minBatchAge` 0 · unrequested batch cannot be cancelled · `batchCallbackDeadline` on an unrequested batch · zero-asset redeem fill.

## Still open

- **Refund-only claim returns an empty handle** and emits no `Claimed` event (`VaultBatcher._claim`).
- **No third-party refund** for a Canceled batch: a contract beneficiary with no `quit` path cannot recover (`quit`; no `recover(batchId, account)`).
- **A cancel queued behind an approval** waits until the manager issues (`cancelRequest`).
- **Redeem cancel needs a valid membership** on the vault; a lapsed one closes the exit.
- **Batcher trusts the upgradeable cUSDC**: a future wrap/unwrap fee would break accounting.
- **Second callback after `finalizeUnwrap`** needs `unwrapAmount`; no test forks Sepolia.
- **Zero wrap on Cancel**: not checked against Sepolia's cUSDC.
- **Refund below one cShare unit** sets no refund rate (dust).
- **Leftover fromToken underlying** is never swept (dust).
- **Donation can push the wrapper over its supply cap** (very costly; every wrap would revert).
- **`finalizeUnwrap` try/catch** treats any revert as "already finalized"; no exploit path found.

---

> ⚠️ AI-generated review. No guarantee of security; get a team review before production.
