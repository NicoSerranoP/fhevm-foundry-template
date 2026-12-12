# Zama Confidential Vault over the Centrifuge Sepolia pool

The pool is the one the Centrifuge fork deployed and recorded
(`dependencies/centrifuge-protocol-main/deployments/sepolia-<id>/`): an async ERC-7540 vault over Zama's Sepolia
USDC (`USDC_MOCK` in [Zama's protocol registry](https://github.com/zama-ai/protocol-registry), 6 decimals, anyone can
`mint` up to 1,000,000 a call). Its `VaultInvestor` is replaced by a Zama Confidential Vault, built the way Zama's
Confidential Vaults are:

| Contract | Role |
|---|---|
| cUSDC, Zama's own | ERC-7984 wrapper of the pool's USDC (`CONFIDENTIAL_USDC_MOCK` in the registry, `0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639`): users shield USDC into an encrypted balance |
| `ConfidentialWrapper` cShare | ERC-7984 wrapper of the pool's share token (18 decimals, wrapped at `rate() = 1e12`) |
| `DepositVaultBatcher` | pools cUSDC, deposits the aggregate into the vault, distributes cShare |
| `RedeemVaultBatcher` | pools cShare, redeems the aggregate from the vault, distributes cUSDC |

cUSDC is not deployed here: the batchers take Zama's, the one Zama's own USDC vault batchers take and its token
wrapper registry lists. It is an upgradeable proxy owned by Zama's protocol DAO, which can pause it, block addresses,
and add observers who may decrypt the balances and amounts it holds.

Each batcher is the vault's controller and owner, so the vault sees one investor. Users join a batch with an
encrypted amount, by `confidentialTransferAndCall` to the batcher or through its `join`; only the batch aggregate is
ever decrypted. ERC-7540's asynchrony lives inside a batch's
`Dispatched` state: the first `dispatchBatchCallback` sends the request, the pool manager fulfills it, and a second
`dispatchBatchCallback`, with the same KMS answer, claims it and finalizes the batch.

## What is public

Public: who joins and when, each batch's aggregate, its exchange and refund rates, and the amounts of `wrap` / `unwrap`
(shielding and unshielding). Encrypted: how much each user joined with, each claim, and every cUSDC and cShare
balance. A batch with a single participant reveals that participant's amount; `minBatchAge` keeps a batch open
long enough to gather more, counted from the batch's first deposit (a batch that sat empty gives later users the
whole window). Anyone can still start that window with a zero join, so the window lowers the odds and does not
rule the leak out. Shielding an amount and joining with it right after links the two.

## Through Zama's multi-vault router

Zama's multi-vault router (`VAULT_BATCHER_ROUTER` in the registry, `0xD5BBFF95F3401aeC3B111664F6b72EdAe73814e8`)
joins several batchers in one call, and Zama's vault SDK uses it for a vault group: every vault of the group gets a
leg, the target's carrying the amount and the others' an encrypted zero. The router hides how a deposit splits,
not which batchers it went through: every leg's batcher is in the calldata and emits `Joined` for the user.

The batchers here can be legs. The router calls `join(beneficiary, handle, "")`, which pulls the leg's amount from
the router and credits the user, as `join` does on Zama's own batchers. A deposit group needs one from-token for all
its vaults, which is why the deposit batcher takes Zama's cUSDC: it can share a group with Zama's USDC vault batchers.
The router takes a deposit only in a wrapper Zama's registry lists, as cUSDC is; this project's cShare is not listed,
so redemptions can use only the router's pull path (`router.join`), which is how the SDK redeems a group anyway.
`test/VaultRouter.t.sol` runs both paths against the router's verified source.

## Running

The setup (`.env`, the deploy, the website's keeper and demo keys) and every command, copy-paste ready, are in the
root README: "Quick Start" and "Sepolia scripts and `forge.sh`", which also explains what `forge.sh` adds to
`forge script` (it loads `.env`, signs with the deployer key, and carries the fork's Sepolia settings:
`--skip-simulation`, a fee cap, retries only while nothing was sent). `DEPLOYMENT_ID` (default `nico2`) names the
Centrifuge deployment; this project records its own contracts in `deployments/sepolia-<id>/confidential-vault.json`.
`deploy` takes the batchers' `minBatchAge` and `callbackDeadline` from `MIN_BATCH_AGE` and `CALLBACK_DEADLINE` in
`.env` (seconds; default 120 and 86400) and its `minAssets` from `MIN_ASSETS` (the vault's asset units; default one
whole unit, 1e6 for USDC). All three are immutable, so changing them means deploying again. `MIN_BATCH_AGE`,
`CALLBACK_DEADLINE` and `MIN_ASSETS` must be above 0. Size `CALLBACK_DEADLINE` above the pool manager's longest
approval cycle: after it anyone can cancel the batcher's request, and a competing investor in the same pool can use
that to take the batch's pro-rata share of the next approval.

A deposit runs `join` → `dispatch` → `settle` (sends the request) → the pool manager's `approveDeposits` and
`issueShares` → `notifyDeposit` (anyone) → `settle` again, with the same KMS answer (claims the fulfilment) →
`claim`. The redemption is the same with `redeem`, the pool manager's `approveRedeems(<cleartext * 1e12>)` (shares,
18 decimals), `revokeShares()` and `notifyRedeem(<redeemBatcher>)`. `PoolManager.updateSharePrice(<price, 18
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
- **Route.** The multi-vault router takes only legs the user encrypted for it, with an input proof
  (`MissingInputProof` otherwise), so joining through it needs the SDK too.

## Limits

- One batch is in flight at a time: the vault keeps one request per controller, so a batch is dispatched only once
  the previous one settled.
- A batch settles once the vault filled or cancelled as much as the batch requested, or once a cancel of its own
  came back. Fulfilled whole (approvals can span epochs), it finalizes; cancelled whole, it is cancelled and users
  `quit` with their deposits. Partly fulfilled and partly cancelled, it finalizes and every `claim` pays the
  fulfilled fraction in the to-token and refunds the rest in the from-token, at the batch's public `refundRate`.
- The vault lets anyone request with a batcher as controller, so what it holds for the batcher is not one batch's
  alone. A request someone else adds can neither hold a batch nor take its fill: the batch settles on what the
  vault filled since its request (never on what came back cancelled), its refund never exceeds its own request,
  and what others add only adds to what its users receive. Tokens sent straight to a batcher add to the next
  output too, unless they would overflow its exchange rate (a uint64): the owner receives that excess.
- While the vault holds part of what it owes the batcher behind the share token's transfer rules (a lapsed
  membership under `FullRestrictions`, a freeze), its views read zero for that part and the batch waits.
- A fill the vault paid nothing for (a revoke at share price 0) settles refund-only with nothing to pay, instead of
  blocking the batcher.
- `cancelRequest` also works before a request reached the vault (the vault refused it): the owner at any time,
  anyone `callbackDeadline` after the dispatch. The next `settle` then cancels the batch and its users `quit`.
- `minAssets`: the least value (in the vault's asset units) a batch puts through the vault: a batch worth less (a
  redemption valued at the vault's share price) is cancelled at the first `settle` instead of requested, and its
  users `quit`. A cancelled request the vault filled for less, valued at the price the vault filled it, settles
  refund-only: its exchange rate is 0, `claim` pays only the refund, and the filled dust stays claimable at the
  vault, where the next batch to settle claims it with its own output. Both keep the vault's rounding from leaving
  a batch with no exchange rate to settle at. Keep `MIN_ASSETS` small in value, as it bounds what one batch can
  pass on to the next.
- cShare (`ConfidentialShareWrapper`) applies the share token's transfer rules to its own transfers, so an account
  the pool froze cannot move its cShare, and a claim for a frozen account waits until the pool unfreezes it.
- The website keeper key (`VITE_KEEPER_PRIVATE_KEY`) ships in the browser bundle. If you make it a pool manager
  (`updateHubManager`), anyone can read it and then act as a manager: set prices, approve and issue, add or
  remove managers, and withdraw escrowed assets. Use it on a demo pool with mock tokens only, or run the keeper
  server-side.
- The cancel deadline helps only against a manager who leaves the request pending. A manager who approves part
  of it and never issues the shares (or revokes them) leaves a cancel queued behind that approval. With hub and
  spoke on one chain, a manager force-cancel queued behind an approval blocks the request in Centrifuge v3.3
  until the manager approves the rest: the vault rejects the cancellation the batcher did not ask for, and the
  hub rejects the batcher's own (`test_managerForceCancel_queuedBehindAnApprovalWaitsForTheRest`).
