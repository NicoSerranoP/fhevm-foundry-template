// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

import {IAsyncVault} from "centrifuge-protocol/src/vaults/interfaces/IAsyncVault.sol";

/// @notice Zama Confidential Vault batcher for an asynchronous ERC-7540 vault such as a Centrifuge RWA pool.
///
///         Users join the open batch with an encrypted amount of {fromToken}: by `confidentialTransferAndCall` to this
///         contract, or through {join}, which Zama's multi-vault router calls. Only the batch aggregate is ever
///         decrypted, and the batcher is the vault's single controller and owner, so the vault sees one investor
///         and no individual position.
///
///         A batch moves through BatcherConfidential's states; the vault's asynchrony lives inside `Dispatched`:
///
///         1. `dispatchBatch()` (anyone): closes the open batch and asks {fromToken} to unwrap and publicly decrypt
///            its aggregate. One batch is in flight at a time, since the vault keeps one request per controller.
///         2. `dispatchBatchCallback(batchId, cleartext, proof)` (anyone, with the KMS proof): finalizes the unwrap
///            and sends the ERC-7540 request for the whole aggregate. Returns `Partial`: the batch stays Dispatched.
///            A batch worth less than {minAssets} is cancelled here instead, for its users to quit with their
///            deposits: the vault's rounding could leave so small a batch with no output to settle on.
///         3. The vault's manager approves the request and fulfills it (off this contract).
///         4. `dispatchBatchCallback` again, with the same cleartext and proof: claims what the vault settled, wraps
///            the proceeds into {toToken} and fixes the batch's exchange rate. The batch is Finalized.
///         5. `claim(batchId, account)` (anyone): sends `account` its encrypted share of the proceeds.
///
///         A request the manager leaves unfulfilled is not a trap: {callbackDeadline} after it reached the vault,
///         anyone may {cancelRequest} it (the owner may at any time). The vault returns what it had not fulfilled,
///         and the batch settles on what came back:
///
///         - all of it fulfilled: Finalized, every user claims {toToken}.
///         - none of it: Canceled, every user quits with their exact deposit.
///         - part of each (the cancel met a partial approval): Finalized, and every user's claim pays the same
///           fraction of their deposit in {toToken} at the batch's {exchangeRate} and refunds the rest in
///           {fromToken} at its {refundRate}. If the filled part is worth less than {minAssets}, or too little for
///           a nonzero exchange rate, the batch is Finalized refund-only: its exchange rate is 0, claims pay only
///           the refund, and the filled dust stays claimable at the vault, where the next batch to settle claims it
///           with its own output. A fill the vault paid nothing for settles the same way, with nothing to pay.
///
///         A vault that refuses the request is no trap either: the same {cancelRequest}, from {callbackDeadline}
///         after the dispatch, cancels the batch before its request, for users to quit with their deposits.
///
///         The vault lets anyone request with this batcher as controller, so what it holds for the batcher is not
///         this batch's alone. A request someone else adds can neither hold a batch nor take its fill: the batch
///         settles once the vault filled or cancelled as much as it requested, or once a cancel of its own came back;
///         it is valued on what the vault filled since its request, never on what came back cancelled; and its
///         refund never exceeds its own request. What others add only ever adds to what the batch's users receive.
///         While the vault holds back part of what it owes the batcher (a transfer restriction on it, such as an
///         expired membership or a freeze), its views read zero for that part, and the batch waits.
abstract contract VaultBatcher is ZamaEthereumConfig, Ownable, BatcherConfidential {
    using SafeERC20 for IERC20;

    /// @dev Centrifuge's vaults keep one request per controller, always under id 0
    uint256 internal constant REQUEST_ID = 0;

    /// @dev How far, in the vault's input token, its rounding may leave a fill short of what it took: the vault
    ///      reports a deposit fill through a weighted-average price rounded down, a unit off at each fulfillment
    uint256 private constant FILL_TOLERANCE = 10;

    /// @dev See {vault}, {minBatchAge}, {callbackDeadline} and {minAssets}
    IAsyncVault internal immutable VAULT;
    uint256 private immutable MIN_BATCH_AGE;
    uint256 private immutable CALLBACK_DEADLINE;
    uint256 private immutable MIN_ASSETS;

    mapping(uint256 batchId => uint256) private _openedAt;
    mapping(uint256 batchId => uint256) private _firstJoinedAt;
    mapping(uint256 batchId => uint256) private _dispatchedAt;
    mapping(uint256 batchId => uint256) private _requestedAt;
    mapping(uint256 batchId => uint256) private _filledAtRequest;
    mapping(uint256 batchId => uint256) private _claimableAtRequest;
    mapping(uint256 batchId => bool) private _cancelRequested;
    mapping(uint256 batchId => uint64) private _refundRate;
    mapping(uint256 batchId => bool) private _refundOnly;
    mapping(uint256 batchId => mapping(address account => bool)) private _refunded;

    /// @notice Batch `batchId`'s aggregate was requested from the vault, `amount` in the vault's units
    event VaultRequested(uint256 indexed batchId, uint256 amount);

    /// @notice `caller` asked the vault to cancel batch `batchId`'s request, or, before the batch reached the vault,
    ///         cancelled the batch itself
    event VaultCancelRequested(uint256 indexed batchId, address indexed caller);

    /// @notice The vault settled batch `batchId` partly fulfilled and partly cancelled: claims refund the cancelled
    ///         part at `refundRate` {fromToken} per {fromToken} deposited, with {exchangeRateDecimals}
    event BatchPartlyCancelled(uint256 indexed batchId, uint64 refundRate);

    /// @notice `account`'s claim on batch `batchId` refunded `amount` of {fromToken}
    event Refunded(uint256 indexed batchId, address indexed account, euint64 amount);

    /// @dev Batch `batchId` is still being settled by the vault, so the next one cannot be dispatched yet
    error BatchInFlight(uint256 batchId);

    /// @dev Batch `batchId` stays open for joins until `readyAt`
    error BatchTooYoung(uint256 batchId, uint256 readyAt);

    /// @dev Nobody joined batch `batchId`
    error EmptyBatch(uint256 batchId);

    /// @dev The vault has not settled batch `batchId`'s request yet
    error RequestNotSettled(uint256 batchId);

    /// @dev Only the owner may cancel batch `batchId`'s request before `cancelableAt`
    error CancelTooEarly(uint256 batchId, uint256 cancelableAt);

    /// @dev A batch needs a window, or its first deposit is dispatched alone and its amount decrypted
    error InvalidMinBatchAge();

    /// @dev The callback deadline must leave the vault's manager some time
    error InvalidCallbackDeadline();

    /// @dev The least value a batch puts through the vault must be above zero
    error InvalidMinAssets();

    /// @dev A wrapper's underlying token is not the vault's `expected` token
    error TokenMismatch(address expected, address actual);

    /// @dev The beneficiary cannot be the zero address
    error InvalidBeneficiary();

    constructor(
        IAsyncVault vault_,
        IERC7984ERC20Wrapper fromToken_,
        IERC7984ERC20Wrapper toToken_,
        uint256 minBatchAge_,
        uint256 callbackDeadline_,
        uint256 minAssets_,
        address owner_
    ) Ownable(owner_) BatcherConfidential(fromToken_, toToken_) {
        require(minBatchAge_ != 0, InvalidMinBatchAge());
        require(callbackDeadline_ != 0, InvalidCallbackDeadline());
        require(minAssets_ != 0, InvalidMinAssets());
        VAULT = vault_;
        MIN_BATCH_AGE = minBatchAge_;
        CALLBACK_DEADLINE = callbackDeadline_;
        MIN_ASSETS = minAssets_;
        _openedAt[currentBatchId()] = block.timestamp;
    }

    /// @notice Dispatches the open batch once it is {minBatchAge} old and the previous batch has settled
    function dispatchBatch() public virtual override {
        uint256 batchId = currentBatchId();
        if (batchId > 1 && batchState(batchId - 1) == BatchState.Dispatched) revert BatchInFlight(batchId - 1);

        uint256 readyAt = batchReadyAt(batchId);
        require(block.timestamp >= readyAt, BatchTooYoung(batchId, readyAt));
        require(FHE.isInitialized(totalDeposits(batchId)), EmptyBatch(batchId));

        _dispatchedAt[batchId] = block.timestamp;
        super.dispatchBatch();
        _openedAt[batchId + 1] = block.timestamp;
    }

    /// @notice Pulls an encrypted amount of {fromToken} from the caller into the open batch and credits it to
    ///         `beneficiary`. The caller must have made this batcher an operator of its {fromToken} balance
    ///         (`setOperator`). This is how Zama's multi-vault router (VaultBatcherConfidentialRouter) joins a batcher
    ///         for a user. It takes the same signature as `join` on Zama's own vault batchers
    ///         (IVaultBatcherConfidential), so a router call can fan one deposit out across theirs and this one.
    ///
    ///         With an `inputProof`, `encryptedAmount` is the caller's encrypted input for this contract. With an
    ///         empty proof it must be a handle that the caller may use and that this batcher may use too. The
    ///         router meets both: it verifies the user's input itself, grants this batcher transient access, and
    ///         calls with an empty proof.
    ///
    ///         Like a join by `confidentialTransferAndCall`, this credits what the transfer moved: an encrypted zero
    ///         if the caller could not pay. The returned amount is transiently allowed to the caller.
    function join(address beneficiary, externalEuint64 encryptedAmount, bytes calldata inputProof)
        external
        nonReentrant
        returns (euint64 joined)
    {
        require(beneficiary != address(0), InvalidBeneficiary());

        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        FHE.allowTransient(amount, address(fromToken()));
        euint64 transferred = fromToken().confidentialTransferFrom(msg.sender, address(this), amount);
        joined = _join(beneficiary, transferred);
        FHE.allowTransient(joined, msg.sender);
    }

    /// @dev A batch that sat empty gives later users {minBatchAge} to join it too: counted from when it opened, a
    ///      batch could be dispatched right after its first deposit, and its decrypted aggregate would be that one
    ///      user's amount
    function _join(address to, euint64 amount) internal override returns (euint64) {
        uint256 batchId = currentBatchId();
        if (_firstJoinedAt[batchId] == 0) _firstJoinedAt[batchId] = block.timestamp;
        return super._join(to, amount);
    }

    /// @notice The async ERC-7540 vault this batcher invests in
    function vault() public view returns (IAsyncVault) {
        return VAULT;
    }

    /// @notice How long a batch stays open for joins before it can be dispatched. A longer window gathers more
    ///         participants, so that the decrypted aggregate says less about any one of them.
    function minBatchAge() public view returns (uint256) {
        return MIN_BATCH_AGE;
    }

    /// @notice How long the vault's manager has to settle a batch's request, from the moment it reached the vault,
    ///         before anyone may cancel it
    function callbackDeadline() public view returns (uint256) {
        return CALLBACK_DEADLINE;
    }

    /// @notice The least value, in the vault's asset units, the batcher puts through the vault, set at deployment
    ///         to an amount worth little (1e6, 1 USDC, for a USDC pool). Smaller batches are cancelled before they
    ///         reach the vault, and a cancelled request the vault filled for less settles refund-only: what it
    ///         filled goes to the next batch, so the amount bounds what one batch can pass on to the next.
    function minAssets() public view returns (uint256) {
        return MIN_ASSETS;
    }

    /// @notice {minBatchAge}, which every batch keeps. Zama's vault SDK reads a batch's age from here, as on its
    ///         own batchers, whose age can change from one batch to the next.
    function batchMinBatchAge(uint256) external view returns (uint256) {
        return MIN_BATCH_AGE;
    }

    /// @notice Never paused: this batcher has no pause. Zama's vault SDK reads it before offering a batcher for joins.
    function paused() external pure returns (bool) {
        return false;
    }

    /// @notice Never closed: there is always an open batch to join, since dispatching one opens the next. Zama's
    ///         vault SDK reads it, as for `paused`.
    function closed() external pure returns (bool) {
        return false;
    }

    /// @notice Asks the vault to cancel batch `batchId`'s request (ERC-7887). The owner may at any time, anyone
    ///         from {cancelableAt}. Once the vault returns what it had not fulfilled, {dispatchBatchCallback}
    ///         settles the batch on it: Canceled if the vault returned everything, Finalized with a refund otherwise.
    ///         A dispatched batch whose request has not reached the vault (the vault refused it) is cancelled
    ///         itself: {dispatchBatchCallback} then cancels it, for users to quit with their deposits.
    function cancelRequest(uint256 batchId) external nonReentrant {
        _validateStateBitmap(batchId, _encodeStateBitmap(BatchState.Dispatched));
        if (msg.sender != owner()) {
            uint256 cancelableAt_ = cancelableAt(batchId);
            require(block.timestamp >= cancelableAt_, CancelTooEarly(batchId, cancelableAt_));
        }

        _cancelRequested[batchId] = true;
        if (requested(batchId)) _vaultCancel();
        emit VaultCancelRequested(batchId, msg.sender);
    }

    /// @notice When batch `batchId` can be dispatched, for the open batch: {minBatchAge} after its first deposit,
    ///         or after it opened while it is empty
    function batchReadyAt(uint256 batchId) public view returns (uint256) {
        uint256 firstJoinedAt = _firstJoinedAt[batchId];
        return (firstJoinedAt == 0 ? _openedAt[batchId] : firstJoinedAt) + MIN_BATCH_AGE;
    }

    /// @notice When batch `batchId` was opened
    function batchCreatedAt(uint256 batchId) public view returns (uint256) {
        return _openedAt[batchId];
    }

    /// @notice When batch `batchId` was dispatched, 0 before
    function batchDispatchedAt(uint256 batchId) public view returns (uint256) {
        return _dispatchedAt[batchId];
    }

    /// @notice When batch `batchId`'s aggregate was requested from the vault, 0 before
    function requestedAt(uint256 batchId) public view returns (uint256) {
        return _requestedAt[batchId];
    }

    /// @notice Whether batch `batchId`'s aggregate was requested from the vault
    function requested(uint256 batchId) public view returns (bool) {
        return _requestedAt[batchId] != 0;
    }

    /// @notice From when anyone may cancel batch `batchId`: {callbackDeadline} after its request reached the vault,
    ///         or after its dispatch while it has not; 0 before the dispatch
    function cancelableAt(uint256 batchId) public view returns (uint256) {
        uint256 from = requested(batchId) ? _requestedAt[batchId] : _dispatchedAt[batchId];
        return from == 0 ? 0 : from + CALLBACK_DEADLINE;
    }

    /// @notice How long after its dispatch batch `batchId` becomes cancelable by anyone. The deadline runs from
    ///         the request, so this counts the time the request took to reach the vault once it did.
    function batchCallbackDeadline(uint256 batchId) public view returns (uint256) {
        uint256 requestedAt_ = _requestedAt[batchId];
        return requestedAt_ == 0 ? CALLBACK_DEADLINE : requestedAt_ - _dispatchedAt[batchId] + CALLBACK_DEADLINE;
    }

    /// @notice What a claim on batch `batchId` refunds in {fromToken} per {fromToken} deposited, with
    ///         {exchangeRateDecimals}: nonzero only for a batch the vault settled partly cancelled
    function refundRate(uint256 batchId) public view returns (uint64) {
        return _refundRate[batchId];
    }

    /// @notice Whether `account`'s claim on batch `batchId` was paid its refund
    function refunded(uint256 batchId, address account) public view returns (bool) {
        return _refunded[batchId][account];
    }

    /// @inheritdoc BatcherConfidential
    /// @dev A refund-only batch is Finalized with an exchange rate of 0, which BatcherConfidential alone would
    ///      read as still Dispatched
    function batchState(uint256 batchId) public view virtual override returns (BatchState) {
        return _refundOnly[batchId] ? BatchState.Finalized : super.batchState(batchId);
    }

    /// @inheritdoc BatcherConfidential
    /// @dev 9 decimals, as Zama's Confidential Vaults: precise enough for an RWA share price that moves slowly
    function exchangeRateDecimals() public pure virtual override returns (uint8) {
        return 9;
    }

    /// @dev Pays the {toToken} output as BatcherConfidential does (none for a refund-only batch), and the refund of
    ///      a partly cancelled batch once
    function _claim(uint256 batchId, address account) internal virtual override returns (euint64 sent) {
        // Read before super, which zeroes the deposit once it pays out
        euint64 deposit = deposits(batchId, account);
        if (_refundOnly[batchId]) {
            // No output to send, and BatcherConfidential's transfer of none would fail on the {toToken} balance this
            // batch never filled
            require(FHE.isInitialized(deposit), ZeroDeposits(batchId, account));
        } else {
            sent = super._claim(batchId, account);
        }

        uint64 refundRate_ = _refundRate[batchId];
        if (refundRate_ == 0 || _refunded[batchId][account]) return sent;
        // super keeps the deposit when its transfer moves nothing, so the claim can be repeated: the refund cannot
        _refunded[batchId][account] = true;

        euint64 refund = FHE.asEuint64(
            FHE.div(FHE.mul(FHE.asEuint128(deposit), refundRate_), uint128(10) ** exchangeRateDecimals())
        );
        FHE.allowTransient(refund, address(fromToken()));
        euint64 paid = fromToken().confidentialTransfer(account, refund);

        emit Refunded(batchId, account, paid);
    }

    /// @dev The first call requests the aggregate from the vault; later calls settle it once the vault did
    function _executeRoute(uint256 batchId, uint256 amount) internal virtual override returns (ExecuteOutcome) {
        uint256 underlyingAmount = amount * fromToken().rate();

        if (!requested(batchId)) {
            if (_cancelRequested[batchId] || _assetValue(underlyingAmount) < MIN_ASSETS) return ExecuteOutcome.Cancel;
            _requestedAt[batchId] = block.timestamp;
            // What the vault already holds for this batcher (an earlier batch's dust) is not this batch's fill
            _filledAtRequest[batchId] = _vaultFilled();
            _claimableAtRequest[batchId] = _vaultClaimable();
            _vaultRequest(underlyingAmount);
            emit VaultRequested(batchId, underlyingAmount);
            return ExecuteOutcome.Partial;
        }

        // The views below read zero for what the vault holds back, which would settle the batch on a false zero
        require(!_vaultHeld(), RequestNotSettled(batchId));

        // What the vault owes in {toToken}'s underlying: this batch's fill, plus any fill an earlier refund-only
        // batch left there, or that the vault made on a request someone else added for this batcher
        uint256 claimable = _vaultClaimable();
        uint256 cancelled = _vaultClaimableCancel();
        uint256 filled = _growth(_vaultFilled(), _filledAtRequest[batchId]);
        require(
            _vaultPending() == 0
                || (!_vaultCancelPending()
                    && (_cancelRequested[batchId] || filled + cancelled + FILL_TOLERANCE >= underlyingAmount)),
            RequestNotSettled(batchId)
        );

        // Whether the fill can pay out is decided before claiming it: a refund-only batch returns `Partial`, and
        // BatcherConfidential reverts a `Partial` step that changes this contract's balance of {toToken}'s
        // underlying. A split batch pays out only a fill worth {minAssets}, valued at the price the vault filled it.
        uint256 value = _fillValue(filled, _growth(claimable, _claimableAtRequest[batchId]));
        // Tokens sent to this contract add to the output, unless they would overflow its uint64 exchange rate
        uint256 held = IERC20(toToken().underlying()).balanceOf(address(this));
        bool releases = !_fits(amount, held + claimable);
        bool pays = (cancelled == 0 || value >= MIN_ASSETS)
            && _outputRate(amount, releases ? claimable : held + claimable) != 0;
        if (!pays && cancelled >= underlyingAmount) {
            // Nothing of this batch that pays out was filled; what is claimable is dust, and stays at the vault.
            // BatcherConfidential rewraps the whole aggregate for users to quit with, so all of it must be back.
            _vaultClaimCancel();
            return ExecuteOutcome.Cancel;
        }

        if (pays) {
            // What overflows goes to the owner, so that the batch settles on the vault's payment alone
            if (releases) IERC20(toToken().underlying()).safeTransfer(owner(), held);
            _vaultClaim(claimable);
        }
        // What came back beyond this batch's own request was someone else's, and stays in the batcher
        if (cancelled != 0) _refundCancelled(batchId, amount, Math.min(cancelled, underlyingAmount));
        if (pays) return ExecuteOutcome.Complete;

        // Refund-only: the fill stays claimable at the vault for the next batch that settles. `Partial` leaves
        // BatcherConfidential's state alone; {batchState} reads the batch as Finalized.
        _refundOnly[batchId] = true;
        emit BatchFinalized(batchId, 0);
        return ExecuteOutcome.Partial;
    }

    /// @dev The exchange rate BatcherConfidential would fix for a batch of `amount` on `output` of {toToken}'s
    ///      underlying, as its `dispatchBatchCallback` computes it, before its uint64 cast
    function _outputRate(uint256 amount, uint256 output) private view returns (uint256) {
        return Math.mulDiv(output / toToken().rate(), uint256(10) ** exchangeRateDecimals(), amount);
    }

    /// @dev Whether BatcherConfidential can settle `amount` on `output` of {toToken}'s underlying: it wraps the output
    ///      and fixes the exchange rate, both as uint64
    function _fits(uint256 amount, uint256 output) private view returns (bool) {
        return output / toToken().rate() <= type(uint64).max && _outputRate(amount, output) <= type(uint64).max;
    }

    /// @dev How much `current` grew over `atRequest`, and 0 if the vault's rounding moved it down
    function _growth(uint256 current, uint256 atRequest) private pure returns (uint256) {
        return current > atRequest ? current - atRequest : 0;
    }

    /// @dev Takes the cancelled part of batch `batchId`'s request back and wraps `cancelled` of it, at most the
    ///      batch's own request, for claims to refund pro rata. Both the rate and each refund round down, so refunds
    ///      never reach into other batches' deposits.
    function _refundCancelled(uint256 batchId, uint256 amount, uint256 cancelled) private {
        _vaultClaimCancel();

        uint256 wrapped = cancelled / fromToken().rate();
        // A remainder below one wrapped unit stays in the batcher as dust, as with BatcherConfidential's output
        if (wrapped == 0) return;
        fromToken().wrap(address(this), wrapped * fromToken().rate());

        uint64 refundRate_ = SafeCast.toUint64(Math.mulDiv(wrapped, uint256(10) ** exchangeRateDecimals(), amount));
        _refundRate[batchId] = refundRate_;
        emit BatchPartlyCancelled(batchId, refundRate_);
    }

    /// @dev Reverts unless `wrapper` wraps `expected`
    function _checkUnderlying(IERC7984ERC20Wrapper wrapper, address expected) internal view {
        require(wrapper.underlying() == expected, TokenMismatch(expected, wrapper.underlying()));
    }

    /// @dev Requests `amount` of the vault's input token (assets to deposit, or shares to redeem)
    function _vaultRequest(uint256 amount) internal virtual;

    /// @dev Requests the cancellation of the pending request
    function _vaultCancel() internal virtual;

    /// @dev Claims `amount` of the fulfilled request, in its output token (see {_vaultClaimable}); exactly that much
    ///      lands in this contract
    function _vaultClaim(uint256 amount) internal virtual;

    /// @dev Claims the cancelled request back into this contract
    function _vaultClaimCancel() internal virtual;

    /// @dev What the vault has yet to process of the request, in its input token
    function _vaultPending() internal view virtual returns (uint256);

    /// @dev Whether a cancel of the request is on its way through the vault
    function _vaultCancelPending() internal view virtual returns (bool);

    /// @dev What the vault fulfilled of the request and this contract has not claimed, in its input token
    function _vaultFilled() internal view virtual returns (uint256);

    /// @dev Whether the vault holds back part of what it owes this contract: its views then read zero for it
    function _vaultHeld() internal view virtual returns (bool);

    /// @dev What a fill is worth in the vault's asset at the price the vault filled it, from its growth in the
    ///      input token (`filled`) and in the output token (`claimable`) since the request
    function _fillValue(uint256 filled, uint256 claimable) internal pure virtual returns (uint256);

    /// @dev What can be claimed of the fulfilled request, in its output token ({toToken}'s underlying): exactly what
    ///      {_vaultClaim} of it pays, so that a batch can be priced before it claims
    function _vaultClaimable() internal view virtual returns (uint256);

    /// @dev What the vault cancelled and will return, in its input token
    function _vaultClaimableCancel() internal view virtual returns (uint256);

    /// @dev What `amount` of the vault's input token is worth in its asset
    function _assetValue(uint256 amount) internal view virtual returns (uint256);
}
