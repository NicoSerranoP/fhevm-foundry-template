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
        assertEq(cUSDC.underlying(), address(usdc));
        assertEq(cUSDC.decimals(), 6);
        assertEq(cUSDC.rate(), 1);

        assertEq(cShare.underlying(), shareToken);
        assertEq(cShare.decimals(), 6);
        assertEq(cShare.rate(), SHARE_RATE);
    }

    function test_constructor_wiresTheBatchers() public view {
        assertEq(address(depositBatcher.vault()), address(vault));
        assertEq(address(depositBatcher.fromToken()), address(cUSDC));
        assertEq(address(depositBatcher.toToken()), address(cShare));

        assertEq(address(redeemBatcher.vault()), address(vault));
        assertEq(address(redeemBatcher.fromToken()), address(cShare));
        assertEq(address(redeemBatcher.toToken()), address(cUSDC));

        VaultBatcher[2] memory batchers = [VaultBatcher(depositBatcher), VaultBatcher(redeemBatcher)];
        for (uint256 i; i < batchers.length; i++) {
            assertEq(batchers[i].owner(), owner);
            assertEq(batchers[i].minBatchAge(), MIN_BATCH_AGE);
            assertEq(batchers[i].callbackDeadline(), CALLBACK_DEADLINE);
            assertEq(batchers[i].minAssets(), 1e6);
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
        new DepositVaultBatcher(vault, cShare, cUSDC, MIN_BATCH_AGE, CALLBACK_DEADLINE, owner);

        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.TokenMismatch.selector, shareToken, address(usdc)));
        new RedeemVaultBatcher(vault, cUSDC, cShare, MIN_BATCH_AGE, CALLBACK_DEADLINE, owner);
    }

    function test_constructor_revertsOnZeroCallbackDeadline() public {
        // Anyone could cancel every request the moment it reached the vault
        vm.expectRevert(VaultBatcher.InvalidCallbackDeadline.selector);
        new DepositVaultBatcher(vault, cUSDC, cShare, MIN_BATCH_AGE, 0, owner);
    }
}
