// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

import {IAsyncVault} from "centrifuge-protocol/src/vaults/interfaces/IAsyncVault.sol";

import {VaultBatcher} from "./VaultBatcher.sol";

/// @notice Confidential deposits into an async ERC-7540 vault: users join with cAsset (e.g. cUSDC) and claim
///         cShare, the confidential wrapper of the vault's share token.
///
///         The batch aggregate goes through `requestDeposit`, the vault's manager approves it and issues the
///         shares, and the batcher `mint`s every claimable share: the exchange rate is cShare per cAsset.
contract DepositVaultBatcher is VaultBatcher {
    using SafeERC20 for IERC20;

    constructor(
        IAsyncVault vault_,
        IERC7984ERC20Wrapper cAsset,
        IERC7984ERC20Wrapper cShare,
        uint256 minBatchAge_,
        uint256 callbackDeadline_,
        uint256 minAssets_,
        address owner_
    ) VaultBatcher(vault_, cAsset, cShare, minBatchAge_, callbackDeadline_, minAssets_, owner_) {
        _checkUnderlying(cAsset, vault_.asset());
        _checkUnderlying(cShare, vault_.share());
    }

    /// @inheritdoc BatcherConfidential
    function routeDescription() public pure override returns (string memory) {
        return "Deposit the batch's assets into an async ERC-7540 vault, and distribute the shares it issues.";
    }

    function _vaultRequest(uint256 assets) internal override {
        IERC20(VAULT.asset()).forceApprove(address(VAULT), assets);
        VAULT.requestDeposit(assets, address(this), address(this));
    }

    function _vaultCancel() internal override {
        VAULT.cancelDepositRequest(REQUEST_ID, address(this));
    }

    function _vaultClaim(uint256 shares) internal override {
        VAULT.mint(shares, address(this), address(this));
    }

    function _vaultClaimCancel() internal override {
        VAULT.claimCancelDepositRequest(REQUEST_ID, address(this), address(this));
    }

    function _vaultPending() internal view override returns (uint256) {
        return VAULT.pendingDepositRequest(REQUEST_ID, address(this));
    }

    function _vaultClaimable() internal view override returns (uint256) {
        return VAULT.maxMint(address(this));
    }

    function _vaultClaimableCancel() internal view override returns (uint256) {
        return VAULT.claimableCancelDepositRequest(REQUEST_ID, address(this));
    }

    function _vaultCancelPending() internal view override returns (bool) {
        return VAULT.pendingCancelDepositRequest(REQUEST_ID, address(this));
    }

    function _vaultFilled() internal view override returns (uint256) {
        return VAULT.maxDeposit(address(this));
    }

    /// @dev The vault's books against its views: `maxMint` and `maxDeposit` read zero while the batcher may not
    ///      receive shares, `claimableCancelDepositRequest` while it may not move them
    function _vaultHeld() internal view override returns (bool) {
        (uint128 maxMint,,,,,, uint128 cancelled,,,) = VAULT.asyncManager().investments(VAULT, address(this));
        return VAULT.maxMint(address(this)) != maxMint
            || VAULT.claimableCancelDepositRequest(REQUEST_ID, address(this)) != cancelled;
    }

    /// @dev The assets the fill took, at the price the vault issued its shares
    function _fillValue(uint256 filled, uint256) internal pure override returns (uint256) {
        return filled;
    }

    function _assetValue(uint256 assets) internal pure override returns (uint256) {
        return assets;
    }
}
