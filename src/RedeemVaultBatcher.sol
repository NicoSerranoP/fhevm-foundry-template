// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

import {IAsyncVault} from "centrifuge-protocol/src/vaults/interfaces/IAsyncVault.sol";

import {VaultBatcher} from "./VaultBatcher.sol";

/// @notice Confidential redemptions from an async ERC-7540 vault: users join with cShare and claim cAsset
///         (e.g. cUSDC), including whatever the share price gained since they deposited.
///
///         The batch aggregate goes through `requestRedeem`, the vault's manager approves it and revokes the
///         shares, and the batcher `withdraw`s every claimable asset: the exchange rate is cAsset per cShare.
///         Withdrawing `maxWithdraw` pays exactly that much, where redeeming `maxRedeem` rounds down, so the
///         batcher knows its output before it claims and leaves nothing behind at the VAULT.
contract RedeemVaultBatcher is VaultBatcher {
    constructor(
        IAsyncVault vault_,
        IERC7984ERC20Wrapper cShare,
        IERC7984ERC20Wrapper cAsset,
        uint256 minBatchAge_,
        uint256 callbackDeadline_,
        uint256 minAssets_,
        address owner_
    ) VaultBatcher(vault_, cShare, cAsset, minBatchAge_, callbackDeadline_, minAssets_, owner_) {
        _checkUnderlying(cShare, vault_.share());
        _checkUnderlying(cAsset, vault_.asset());
    }

    /// @inheritdoc BatcherConfidential
    function routeDescription() public pure override returns (string memory) {
        return "Redeem the batch's shares from an async ERC-7540 vault, and distribute the assets it pays out.";
    }

    function _vaultRequest(uint256 shares) internal override {
        VAULT.requestRedeem(shares, address(this), address(this));
    }

    function _vaultCancel() internal override {
        VAULT.cancelRedeemRequest(REQUEST_ID, address(this));
    }

    function _vaultClaim(uint256 assets) internal override {
        VAULT.withdraw(assets, address(this), address(this));
    }

    function _vaultClaimCancel() internal override {
        VAULT.claimCancelRedeemRequest(REQUEST_ID, address(this), address(this));
    }

    function _vaultPending() internal view override returns (uint256) {
        return VAULT.pendingRedeemRequest(REQUEST_ID, address(this));
    }

    function _vaultClaimable() internal view override returns (uint256) {
        return VAULT.maxWithdraw(address(this));
    }

    function _vaultClaimableCancel() internal view override returns (uint256) {
        return VAULT.claimableCancelRedeemRequest(REQUEST_ID, address(this));
    }

    function _vaultCancelPending() internal view override returns (bool) {
        return VAULT.pendingCancelRedeemRequest(REQUEST_ID, address(this));
    }

    function _vaultFilled() internal view override returns (uint256) {
        return VAULT.maxRedeem(address(this));
    }

    /// @dev The vault's books against its views: `maxWithdraw` and `maxRedeem` read zero while the batcher may not
    ///      move shares, `claimableCancelRedeemRequest` while it may not receive them
    function _vaultHeld() internal view override returns (bool) {
        (, uint128 maxWithdraw,,,,,, uint128 cancelled,,) = VAULT.asyncManager().investments(VAULT, address(this));
        return VAULT.maxWithdraw(address(this)) != maxWithdraw
            || VAULT.claimableCancelRedeemRequest(REQUEST_ID, address(this)) != cancelled;
    }

    /// @dev The assets the vault pays for the fill, fixed when it revoked the shares, whatever the price since
    function _fillValue(uint256, uint256 claimable) internal pure override returns (uint256) {
        return claimable;
    }

    /// @dev At the current price: it only sizes a batch before its request
    function _assetValue(uint256 shares) internal view override returns (uint256) {
        return VAULT.convertToAssets(shares);
    }
}
