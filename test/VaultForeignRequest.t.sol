// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";

import {VaultBatcher} from "../src/VaultBatcher.sol";

import {VaultBaseTest} from "./VaultBase.t.sol";

/// @notice The vault lets anyone request with the batcher as controller (only the owner of the assets or shares is
///         checked), so its pending, filled and cancelled amounts for the batcher are not the batch's alone. What
///         someone else adds must neither hold a batch nor take its fill, and only ever adds to what its users get:
///
///         a request left pending      the batch settles once its own request is filled or cancelled
///         a request then cancelled    the batch keeps its fill, and its refund stops at its own request
///
///         and the batcher reads the vault's books, not a view the vault zeroes while it holds part of them back.
contract VaultForeignRequestTest is VaultBaseTest {
    Account internal eve;
    Account internal carol;

    function setUp() public override {
        super.setUp();
        eve = makeAccount("eve");
        carol = makeAccount("carol");
    }

    /// @dev Eve requests a deposit of her own `assets` with the deposit batcher as controller
    function _foreignDeposit(uint256 assets) internal {
        _nextBlock();
        usdc.mint(eve.addr, assets);
        vm.startPrank(eve.addr);
        usdc.approve(address(vault), assets);
        vault.requestDeposit(assets, address(depositBatcher), eve.addr);
        vm.stopPrank();
    }

    /// @dev Eve buys `assets` worth of shares from the vault as her own controller, at share price 1
    function _eveBuysShares(uint128 assets) internal {
        _nextBlock();
        usdc.mint(eve.addr, assets);
        vm.startPrank(eve.addr);
        usdc.approve(address(vault), assets);
        vault.requestDeposit(assets, eve.addr, eve.addr);
        vm.stopPrank();
        _approveDeposits(assets);
        _issueShares();
        _notifyDeposit(eve.addr);
        vm.prank(eve.addr);
        vault.mint(uint256(assets) * SHARE_RATE, eve.addr, eve.addr);
    }

    // ---------------------------------------------------------------------------------------------
    // A request left pending does not hold the batch
    // ---------------------------------------------------------------------------------------------

    function test_foreignPending_doesNotHoldAFilledBatch() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        _approveDeposits(100e6);
        _issueShares();
        // Behind the approval, so it stays pending once the batch's fill is delivered
        _foreignDeposit(1);
        _notifyDeposit(address(depositBatcher));
        assertEq(vault.pendingDepositRequest(0, address(depositBatcher)), 1);

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cShare), 100e6);
    }

    function test_foreignPending_toleratesTheVaultsRounding() public {
        // At 1.1 the vault reports the fill through a rounded weighted-average price
        _setSharePrice(1.1e18);
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        _approveDeposits(100e6);
        _issueShares();
        _foreignDeposit(1);
        _notifyDeposit(address(depositBatcher));

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(vault.maxMint(address(depositBatcher)), 0);
    }

    function test_foreignPending_aNewRequestAfterTheBatchsOwnCancelDoesNotHoldIt() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        _fulfillDeposits(60e6);

        // The owner's cancel comes back in the same transaction; Eve requests again before the settle
        vm.prank(owner);
        depositBatcher.cancelRequest(1);
        assertEq(vault.claimableCancelDepositRequest(0, address(depositBatcher)), 40e6);
        _foreignDeposit(1);

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cShare), 60e6);
        assertEq(_balanceOf(alice, cUsdc), 40e6);
    }

    function test_foreignPending_aCancelStillOnItsWayHoldsTheBatch() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        _approveDeposits(100e6);
        _issueShares();
        _foreignDeposit(1);
        _notifyDeposit(address(depositBatcher));

        // The fill covers the request, but a cancel the vault has not answered could still return part of it
        vm.mockCall(
            address(vault),
            abi.encodeWithSelector(vault.pendingCancelDepositRequest.selector, 0, address(depositBatcher)),
            abi.encode(true)
        );
        _nextBlock();
        (uint64 cleartext, bytes memory proof) = _publicDecrypt(depositBatcher.unwrapRequestId(1));
        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.RequestNotSettled.selector, 1));
        depositBatcher.dispatchBatchCallback(1, cleartext, proof);

        vm.clearMockedCalls();
        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
    }

    // ---------------------------------------------------------------------------------------------
    // A request then cancelled does not take the batch's fill
    // ---------------------------------------------------------------------------------------------

    function test_foreignCancel_aFilledBatchKeepsItsFill() public {
        _shieldAndJoin(alice, 60e6);
        _shieldAndJoin(bob, 40e6);
        _dispatchAndRequest(depositBatcher, 1);
        _approveDeposits(100e6);
        _issueShares();
        _foreignDeposit(100e6);
        _notifyDeposit(address(depositBatcher));

        // Eve cancels from the deadline: the vault returns her 100, as much as the batch requested
        vm.warp(depositBatcher.cancelableAt(1));
        vm.prank(eve.addr);
        depositBatcher.cancelRequest(1);
        assertEq(vault.claimableCancelDepositRequest(0, address(depositBatcher)), 100e6);

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(vault.maxMint(address(depositBatcher)), 0);

        // The users keep their whole fill, and what came back is refunded to them: Eve's loss is their gain
        depositBatcher.claim(1, alice.addr);
        depositBatcher.claim(1, bob.addr);
        assertEq(_balanceOf(alice, cShare), 60e6);
        assertEq(_balanceOf(bob, cShare), 40e6);
        assertEq(_balanceOf(alice, cUsdc), 60e6);
        assertEq(_balanceOf(bob, cUsdc), 40e6);
    }

    function test_foreignCancel_aPartlyFilledBatchKeepsItsFill() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        _fulfillDeposits(60e6);

        // Eve front-runs the owner's cancel: 40 of the batch and 60 of hers come back
        _foreignDeposit(60e6);
        vm.prank(owner);
        depositBatcher.cancelRequest(1);

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(vault.maxMint(address(depositBatcher)), 0);
        // The refund stops at the batch's own request: the rest of what came back stays in the batcher
        assertEq(depositBatcher.refundRate(1), 1e9);
        assertEq(usdc.balanceOf(address(depositBatcher)), 0);

        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cShare), 60e6);
        assertEq(_balanceOf(alice, cUsdc), 100e6);
    }

    function test_foreignCancel_doesNotTurnAFillRefundOnly() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        _fulfillDeposits(60e6);

        // 99.5 comes back: the fill is still 60, worth more than the minimum
        _foreignDeposit(59.5e6);
        vm.prank(owner);
        depositBatcher.cancelRequest(1);

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertGt(depositBatcher.exchangeRate(1), 0);
        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cShare), 60e6);
        assertEq(_balanceOf(alice, cUsdc), 99.5e6);
    }

    function test_foreignCancel_aPartlyFilledRedemptionKeepsItsFill() public {
        _depositAndClaim(alice, 100e6);
        _eveBuysShares(60e6);

        _sendAndCall(alice, cShare, address(redeemBatcher), 100e6);
        _dispatchAndRequest(redeemBatcher, 1);
        _fulfillRedeems(60e18);

        vm.prank(eve.addr);
        vault.requestRedeem(60e18, address(redeemBatcher), eve.addr);
        vm.warp(redeemBatcher.cancelableAt(1));
        vm.prank(eve.addr);
        redeemBatcher.cancelRequest(1);

        _settle(redeemBatcher, 1);
        _assertState(redeemBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(vault.maxWithdraw(address(redeemBatcher)), 0);

        redeemBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cUsdc), 60e6);
        assertEq(_balanceOf(alice, cShare), 100e6);
    }

    // ---------------------------------------------------------------------------------------------
    // A fill is valued at the price the vault filled it
    // ---------------------------------------------------------------------------------------------

    function test_redeemFill_isValuedAtTheRevocationPrice() public {
        _depositAndClaim(alice, 100e6);
        _sendAndCall(alice, cShare, address(redeemBatcher), 100e6);
        _dispatchAndRequest(redeemBatcher, 1);
        _fulfillRedeems(90e18);
        assertEq(vault.maxWithdraw(address(redeemBatcher)), 90e6);

        // The share price collapses after the vault fixed the 90 USDC it pays for the fill
        _setSharePrice(0.001e18);
        vm.prank(owner);
        redeemBatcher.cancelRequest(1);

        _settle(redeemBatcher, 1);
        _assertState(redeemBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(vault.maxWithdraw(address(redeemBatcher)), 0);
        redeemBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cUsdc), 90e6);
        assertEq(_balanceOf(alice, cShare), 10e6);
    }

    function test_zeroOutput_aFillTheVaultPaidNothingForSettles() public {
        _depositAndClaim(alice, 100e6);
        _sendAndCall(alice, cShare, address(redeemBatcher), 100e6);
        _dispatchAndRequest(redeemBatcher, 1);

        // A write-off: the vault revokes the batch's shares for nothing
        _setSharePrice(0);
        _fulfillRedeems(100e18);
        assertEq(vault.maxWithdraw(address(redeemBatcher)), 0);
        assertEq(vault.pendingRedeemRequest(0, address(redeemBatcher)), 0);

        _settle(redeemBatcher, 1);
        _assertState(redeemBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(redeemBatcher.exchangeRate(1), 0);
        redeemBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cUsdc), 0);
    }

    // ---------------------------------------------------------------------------------------------
    // What the vault holds back
    // ---------------------------------------------------------------------------------------------

    function test_heldBack_theBatchWaitsWhileAViewReadsAFalseZero() public {
        _shieldAndJoin(alice, 60e6);
        _dispatchAndRequest(depositBatcher, 1);
        _fulfillDeposits(30e6);
        vm.prank(owner);
        depositBatcher.cancelRequest(1);

        // A restriction on the batcher (an expired membership, a freeze) zeroes the vault's view of the fill
        vm.mockCall(
            address(vault), abi.encodeWithSelector(vault.maxMint.selector, address(depositBatcher)), abi.encode(0)
        );
        _nextBlock();
        (uint64 cleartext, bytes memory proof) = _publicDecrypt(depositBatcher.unwrapRequestId(1));
        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.RequestNotSettled.selector, 1));
        depositBatcher.dispatchBatchCallback(1, cleartext, proof);

        vm.clearMockedCalls();
        _settle(depositBatcher, 1);
        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cShare), 30e6);
        assertEq(_balanceOf(alice, cUsdc), 30e6);
        assertEq(IERC20(shareToken).balanceOf(address(depositBatcher)), 0);
    }
}
