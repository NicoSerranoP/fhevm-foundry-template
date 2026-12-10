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
        address owner_
    ) VaultBatcher(vault_, cAsset, cShare, minBatchAge_, callbackDeadline_, owner_) {
        _checkUnderlying(cAsset, vault_.asset());
        _checkUnderlying(cShare, vault_.share());
    }

    /// @inheritdoc BatcherConfidential
    function routeDescription() public pure override returns (string memory) {
        return "Deposit the batch's assets into an async ERC-7540 vault, and distribute the shares it issues.";
    }

    function _vaultRequest(uint256 assets) internal override {
        IERC20(vault.asset()).forceApprove(address(vault), assets);
        vault.requestDeposit(assets, address(this), address(this));
    }

    function _vaultCancel() internal override {
        vault.cancelDepositRequest(REQUEST_ID, address(this));
    }

    function _vaultClaim(uint256 shares) internal override {
        vault.mint(shares, address(this), address(this));
    }

    function _vaultClaimCancel() internal override {
        vault.claimCancelDepositRequest(REQUEST_ID, address(this), address(this));
    }

    function _vaultPending() internal view override returns (uint256) {
        return vault.pendingDepositRequest(REQUEST_ID, address(this));
    }

    function _vaultClaimable() internal view override returns (uint256) {
        return vault.maxMint(address(this));
    }

    function _vaultClaimableCancel() internal view override returns (uint256) {
        return vault.claimableCancelDepositRequest(REQUEST_ID, address(this));
    }

    function _assetValue(uint256 assets) internal pure override returns (uint256) {
        return assets;
    }
}
