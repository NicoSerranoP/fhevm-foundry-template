// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {KMSVerifier} from "@fhevm/host-contracts/contracts/KMSVerifier.sol";
import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";

import {VaultBatcher} from "../src/VaultBatcher.sol";

import {VaultBaseTest} from "./VaultBase.t.sol";

/// @notice A batch's way through the asynchronous vault: when it can be dispatched, and when the callback can
///         settle it. Shown on the deposit batcher; the redeem batcher shares the logic.
contract VaultSettleTest is VaultBaseTest {
    // ---------------------------------------------------------------------------------------------
    // Dispatch
    // ---------------------------------------------------------------------------------------------

    function test_dispatch_revertsBeforeMinBatchAge() public {
        _shieldAndJoin(alice, 100e6);
        uint256 readyAt = block.timestamp + MIN_BATCH_AGE;

        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.BatchTooYoung.selector, 1, readyAt));
        depositBatcher.dispatchBatch();
    }

    function test_dispatch_revertsOnEmptyBatch() public {
        vm.warp(block.timestamp + MIN_BATCH_AGE);

        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.EmptyBatch.selector, 1));
        depositBatcher.dispatchBatch();
    }

    function test_dispatch_revertsWhilePreviousBatchInFlight() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);

        _shieldAndJoin(bob, 50e6);
        vm.warp(block.timestamp + MIN_BATCH_AGE);
        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.BatchInFlight.selector, 1));
        depositBatcher.dispatchBatch();

        // Once the vault settled batch 1, batch 2 goes
        _fulfillDeposits(100e6);
        _settle(depositBatcher, 1);

        assertEq(_dispatchAndRequest(depositBatcher, 2), 50e6);
    }

    // ---------------------------------------------------------------------------------------------
    // Settlement
    // ---------------------------------------------------------------------------------------------

    function test_settle_rejectsAForgedCleartext() public {
        _shieldAndJoin(alice, 100e6);
        vm.warp(block.timestamp + MIN_BATCH_AGE);
        depositBatcher.dispatchBatch();

        // The KMS signed 100 USDC: claiming the batch holds 200 fails the signature check
        (uint64 cleartext, bytes memory proof) = _publicDecrypt(depositBatcher.unwrapRequestId(1));
        vm.expectPartialRevert(KMSVerifier.KMSInvalidSigner.selector);
        depositBatcher.dispatchBatchCallback(1, cleartext * 2, proof);
    }

    function test_settle_revertsUntilVaultFulfills() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);

        (uint64 cleartext, bytes memory proof) = _publicDecrypt(depositBatcher.unwrapRequestId(1));
        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.RequestNotSettled.selector, 1));
        depositBatcher.dispatchBatchCallback(1, cleartext, proof);
    }

    function test_settle_waitsForTheWholeRequest() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);

        // The manager approves 60 of the 100 in a first epoch: the batch cannot settle on part of it
        _fulfillDeposits(60e6);

        (uint64 cleartext, bytes memory proof) = _publicDecrypt(depositBatcher.unwrapRequestId(1));
        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.RequestNotSettled.selector, 1));
        depositBatcher.dispatchBatchCallback(1, cleartext, proof);

        // and the remaining 40 in a second one
        _fulfillDeposits(40e6);
        _settle(depositBatcher, 1);

        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cShare), 100e6);
    }

    // ---------------------------------------------------------------------------------------------
    // Minimum value
    // ---------------------------------------------------------------------------------------------

    function test_request_cancelsABatchWorthLessThanTheMinimum() public {
        _shieldAndJoin(alice, 0.6e6);
        _shieldAndJoin(bob, 0.3e6);
        vm.warp(block.timestamp + MIN_BATCH_AGE);
        depositBatcher.dispatchBatch();
        _settle(depositBatcher, 1);

        // 0.9 USDC never reaches the vault
        assertFalse(depositBatcher.requested(1));
        assertEq(vault.pendingDepositRequest(0, address(depositBatcher)), 0);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Canceled);

        vm.prank(alice.addr);
        depositBatcher.quit(1);
        vm.prank(bob.addr);
        depositBatcher.quit(1);
        assertEq(_balanceOf(alice, cUSDC), 0.6e6);
        assertEq(_balanceOf(bob, cUSDC), 0.3e6);
    }

    function test_request_sendsABatchWorthTheMinimum() public {
        assertEq(depositBatcher.minAssets(), 1e6);
        _shieldAndJoin(alice, 1e6);

        assertEq(_dispatchAndRequest(depositBatcher, 1), 1e6);
        assertEq(vault.pendingDepositRequest(0, address(depositBatcher)), 1e6);
    }

    function test_request_valuesARedemptionInAssets() public {
        _depositAndClaim(alice, 10e6);

        // 1.5 cShare at a share price of 0.6 is worth 0.9 USDC
        _setSharePrice(0.6e18);
        _sendAndCall(alice, cShare, address(redeemBatcher), 1.5e6);
        vm.warp(block.timestamp + MIN_BATCH_AGE);
        redeemBatcher.dispatchBatch();
        _settle(redeemBatcher, 1);

        assertFalse(redeemBatcher.requested(1));
        _assertState(redeemBatcher, 1, BatcherConfidential.BatchState.Canceled);
        vm.prank(alice.addr);
        redeemBatcher.quit(1);
        assertEq(_balanceOf(alice, cShare), 10e6);
    }
}
