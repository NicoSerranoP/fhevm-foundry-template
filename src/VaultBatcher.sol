// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

import {IAsyncVault} from "centrifuge-protocol/src/vaults/interfaces/IAsyncVault.sol";

/// @notice Zama Confidential Vault batcher for an asynchronous ERC-7540 vault such as a Centrifuge RWA pool.
///
///         Users join the open batch with an encrypted amount of {fromToken} (`confidentialTransferAndCall` to this
///         contract). Only the batch aggregate is ever decrypted, and the batcher is the vault's single controller
///         and owner, so the vault sees one investor and no individual position.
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
///           with its own output.
abstract contract VaultBatcher is ZamaEthereumConfig, Ownable, BatcherConfidential {
    /// @dev Centrifuge's vaults keep one request per controller, always under id 0
    uint256 internal constant REQUEST_ID = 0;

    /// @notice The async ERC-7540 vault this batcher invests in
    IAsyncVault public immutable vault;

    /// @notice How long a batch stays open for joins before it can be dispatched. A longer window gathers more
    ///         participants, so that the decrypted aggregate says less about any one of them.
    uint256 public immutable minBatchAge;

    /// @notice How long the vault's manager has to settle a batch's request, from the moment it reached the vault,
    ///         before anyone may cancel it
    uint256 public immutable callbackDeadline;

    /// @notice The least value, in the vault's asset, the batcher puts through the vault: one whole unit of it
    ///         (1 USDC for a USDC pool). Smaller batches are cancelled before they reach the vault, and a cancelled
    ///         request the vault filled for less settles refund-only.
    uint256 public immutable minAssets;

    mapping(uint256 batchId => uint256) private _openedAt;
    mapping(uint256 batchId => uint256) private _dispatchedAt;
    mapping(uint256 batchId => uint256) private _requestedAt;
    mapping(uint256 batchId => uint64) private _refundRate;
    mapping(uint256 batchId => bool) private _refundOnly;
    mapping(uint256 batchId => mapping(address account => bool)) private _refunded;

    /// @notice Batch `batchId`'s aggregate was requested from the vault, `amount` in the vault's units
    event VaultRequested(uint256 indexed batchId, uint256 amount);

    /// @notice `caller` asked the vault to cancel batch `batchId`'s request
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

    /// @dev Batch `batchId` has no request at the vault yet
    error NotRequested(uint256 batchId);

    /// @dev Only the owner may cancel batch `batchId`'s request before `cancelableAt`
    error CancelTooEarly(uint256 batchId, uint256 cancelableAt);

    /// @dev The callback deadline must leave the vault's manager some time
    error InvalidCallbackDeadline();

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
        address owner_
    ) Ownable(owner_) BatcherConfidential(fromToken_, toToken_) {
        require(callbackDeadline_ != 0, InvalidCallbackDeadline());
        vault = vault_;
        minBatchAge = minBatchAge_;
        callbackDeadline = callbackDeadline_;
        minAssets = 10 ** IERC20Metadata(vault_.asset()).decimals();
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

    /// @notice Accepts a router-verified confidential allocation, pulls its tokens from the caller and credits them
    ///         to `beneficiary`. An empty proof is valid when the caller already has access to the handle, as the
    ///         multi-vault router grants this batcher transient access before calling.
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
    }

    /// @notice Minimum time a batch remains open, as expected by Zama's vault SDK.
    function batchMinBatchAge(uint256) external view returns (uint256) {
        return minBatchAge;
    }

    /// @notice This batcher does not implement pausing.
    function paused() external pure returns (bool) {
        return false;
    }

    /// @notice This batcher does not close; its current batch remains joinable after dispatch opens the next one.
    function closed() external pure returns (bool) {
        return false;
    }

    /// @notice Asks the vault to cancel batch `batchId`'s request (ERC-7887). The owner may at any time, anyone
    ///         from {cancelableAt}. Once the vault returns what it had not fulfilled, {dispatchBatchCallback}
    ///         settles the batch on it: Canceled if the vault returned everything, Finalized with a refund otherwise.
    function cancelRequest(uint256 batchId) external nonReentrant {
        _validateStateBitmap(batchId, _encodeStateBitmap(BatchState.Dispatched));
        require(requested(batchId), NotRequested(batchId));
        uint256 cancelableAt_ = cancelableAt(batchId);
        require(msg.sender == owner() || block.timestamp >= cancelableAt_, CancelTooEarly(batchId, cancelableAt_));

        _vaultCancel();
        emit VaultCancelRequested(batchId, msg.sender);
    }

    /// @notice When batch `batchId` can be dispatched, for the open batch
    function batchReadyAt(uint256 batchId) public view returns (uint256) {
        return _openedAt[batchId] + minBatchAge;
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

    /// @notice From when anyone may cancel batch `batchId`'s request, 0 before the request
    function cancelableAt(uint256 batchId) public view returns (uint256) {
        uint256 requestedAt_ = _requestedAt[batchId];
        return requestedAt_ == 0 ? 0 : requestedAt_ + callbackDeadline;
    }

    /// @notice How long after its dispatch batch `batchId` becomes cancelable by anyone. The deadline runs from
    ///         the request, so this counts the time the request took to reach the vault once it did.
    function batchCallbackDeadline(uint256 batchId) public view returns (uint256) {
        uint256 requestedAt_ = _requestedAt[batchId];
        return requestedAt_ == 0 ? callbackDeadline : requestedAt_ - _dispatchedAt[batchId] + callbackDeadline;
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
            if (_assetValue(underlyingAmount) < minAssets) return ExecuteOutcome.Cancel;
            _requestedAt[batchId] = block.timestamp;
            _vaultRequest(underlyingAmount);
            emit VaultRequested(batchId, underlyingAmount);
            return ExecuteOutcome.Partial;
        }

        // What the vault owes in {toToken}'s underlying: this batch's fill, plus any fill an earlier refund-only
        // batch left there
        uint256 claimable = _vaultClaimable();
        uint256 cancelled = _vaultClaimableCancel();
        require(_vaultPending() == 0 && (claimable != 0 || cancelled != 0), RequestNotSettled(batchId));

        if (cancelled == 0) {
            _vaultClaim(claimable);
            return ExecuteOutcome.Complete;
        }
        if (cancelled >= underlyingAmount) {
            // None of this batch was filled; what is claimable is an earlier batch's dust, and stays at the vault.
            // BatcherConfidential rewraps the whole aggregate for users to quit with, so all of it must be back.
            _vaultClaimCancel();
            return ExecuteOutcome.Cancel;
        }

        // Part fulfilled, part cancelled. Whether the fill can pay out is decided before claiming it: a refund-only
        // batch returns `Partial`, and BatcherConfidential reverts a `Partial` step that changes this contract's
        // balance of {toToken}'s underlying. A fill the vault paid nothing for leaves nothing claimable.
        bool pays = _assetValue(underlyingAmount - cancelled) >= minAssets && _outputRate(amount, claimable) != 0;
        if (pays) _vaultClaim(claimable);
        _refundCancelled(batchId, amount, cancelled);
        if (pays) return ExecuteOutcome.Complete;

        // Refund-only: the fill stays claimable at the vault for the next batch that settles. `Partial` leaves
        // BatcherConfidential's state alone; {batchState} reads the batch as Finalized.
        _refundOnly[batchId] = true;
        emit BatchFinalized(batchId, 0);
        return ExecuteOutcome.Partial;
    }

    /// @dev The exchange rate BatcherConfidential would fix for a batch of `amount` once this contract claims
    ///      `claimable` more of {toToken}'s underlying, as its `dispatchBatchCallback` computes it
    function _outputRate(uint256 amount, uint256 claimable) private view returns (uint256) {
        uint256 output = IERC20Metadata(toToken().underlying()).balanceOf(address(this)) + claimable;
        return Math.mulDiv(output / toToken().rate(), uint256(10) ** exchangeRateDecimals(), amount);
    }

    /// @dev Takes the cancelled part of batch `batchId`'s request back and wraps it for claims to refund pro rata.
    ///      Both the rate and each refund round down, so refunds never reach into other batches' deposits.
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

    /// @dev What can be claimed of the fulfilled request, in its output token ({toToken}'s underlying): exactly what
    ///      {_vaultClaim} of it pays, so that a batch can be priced before it claims
    function _vaultClaimable() internal view virtual returns (uint256);

    /// @dev What the vault cancelled and will return, in its input token
    function _vaultClaimableCancel() internal view virtual returns (uint256);

    /// @dev What `amount` of the vault's input token is worth in its asset
    function _assetValue(uint256 amount) internal view virtual returns (uint256);
}
