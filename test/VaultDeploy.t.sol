// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {VaultBatcher} from "../src/VaultBatcher.sol";
import {DepositVaultBatcher} from "../src/DepositVaultBatcher.sol";
import {RedeemVaultBatcher} from "../src/RedeemVaultBatcher.sol";

import {VaultBaseTest} from "./VaultBase.t.sol";

/// @notice What the deployment wires together: the confidential wrappers over the pool's USDC and share token,
///         and each batcher over the vault, with its tokens checked against the vault's.
contract VaultDeployTest is VaultBaseTest {
    function test_wrappers_scaleToSixDecimals() public view {
        assertEq(cUsdc.underlying(), address(usdc));
        assertEq(cUsdc.decimals(), 6);
        assertEq(cUsdc.rate(), 1);

        assertEq(cShare.underlying(), shareToken);
        assertEq(cShare.decimals(), 6);
        assertEq(cShare.rate(), SHARE_RATE);
    }

    function test_constructor_wiresTheBatchers() public view {
        assertEq(address(depositBatcher.vault()), address(vault));
        assertEq(address(depositBatcher.fromToken()), address(cUsdc));
        assertEq(address(depositBatcher.toToken()), address(cShare));

        assertEq(address(redeemBatcher.vault()), address(vault));
        assertEq(address(redeemBatcher.fromToken()), address(cShare));
        assertEq(address(redeemBatcher.toToken()), address(cUsdc));

        VaultBatcher[2] memory batchers = [VaultBatcher(depositBatcher), VaultBatcher(redeemBatcher)];
        for (uint256 i; i < batchers.length; i++) {
            assertEq(batchers[i].owner(), owner);
            assertEq(batchers[i].minBatchAge(), MIN_BATCH_AGE);
            assertEq(batchers[i].callbackDeadline(), CALLBACK_DEADLINE);
            assertEq(batchers[i].minAssets(), MIN_ASSETS);
            assertEq(batchers[i].exchangeRateDecimals(), 9);
            assertEq(batchers[i].currentBatchId(), 1);
            assertEq(batchers[i].batchReadyAt(1), block.timestamp + MIN_BATCH_AGE);
            assertEq(batchers[i].batchCreatedAt(1), block.timestamp);
            assertEq(batchers[i].batchCallbackDeadline(1), CALLBACK_DEADLINE);
        }
    }

    function test_constructor_revertsOnWrappersOfOtherTokens() public {
        // The deposit batcher takes cUSDC then cShare, the redeem batcher cShare then cUSDC
        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.TokenMismatch.selector, address(usdc), shareToken));
        new DepositVaultBatcher(vault, cShare, cUsdc, MIN_BATCH_AGE, CALLBACK_DEADLINE, MIN_ASSETS, owner);

        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.TokenMismatch.selector, shareToken, address(usdc)));
        new RedeemVaultBatcher(vault, cUsdc, cShare, MIN_BATCH_AGE, CALLBACK_DEADLINE, MIN_ASSETS, owner);
    }

    function test_constructor_revertsOnZeroCallbackDeadline() public {
        // Anyone could cancel every request the moment it reached the vault
        vm.expectRevert(VaultBatcher.InvalidCallbackDeadline.selector);
        new DepositVaultBatcher(vault, cUsdc, cShare, MIN_BATCH_AGE, 0, MIN_ASSETS, owner);
    }

    function test_constructor_revertsOnZeroMinBatchAge() public {
        vm.expectRevert(VaultBatcher.InvalidMinBatchAge.selector);
        new DepositVaultBatcher(vault, cUsdc, cShare, 0, CALLBACK_DEADLINE, MIN_ASSETS, owner);
    }

    function test_constructor_revertsOnZeroMinAssets() public {
        // A batch decrypting to zero would reach the vault
        vm.expectRevert(VaultBatcher.InvalidMinAssets.selector);
        new RedeemVaultBatcher(vault, cShare, cUsdc, MIN_BATCH_AGE, CALLBACK_DEADLINE, 0, owner);
    }
}
