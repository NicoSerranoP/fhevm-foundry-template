// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";

import {BatchRequestManagerCallLib} from "centrifuge-protocol/test/vaults/utils/BatchRequestManagerCallLib.sol";
import {CastLib} from "centrifuge-protocol/src/misc/libraries/CastLib.sol";
import {RequestId} from "centrifuge-protocol/src/core/types/RequestId.sol";
import {IAsyncRequestManager} from "centrifuge-protocol/src/vaults/interfaces/IVaultManagers.sol";
import {IBatchRequestManager} from "centrifuge-protocol/src/vaults/interfaces/IBatchRequestManager.sol";

import {VaultBatcher} from "../src/VaultBatcher.sol";

import {VaultBaseTest} from "./VaultBase.t.sol";

/// @notice The way out of a request the pool manager does not settle: `cancelRequest` (the owner at any time,
///         anyone {CALLBACK_DEADLINE} after the request reached the vault) asks the vault to cancel it, and the
///         batch settles on whatever the vault returns:
///
///         nothing fulfilled            Canceled: every user quits with their exact deposit
///         part fulfilled, rest back    Finalized: every claim pays the fulfilled fraction in the to-token and
///                                      refunds the rest in the from-token, pro rata
///
///         filled under 1 USDC          Finalized refund-only: claims refund the returned part, and the filled
///                                      dust goes to the next batch's output
///
///         The split case arises when a cancel meets a partial approval, whoever cancels: the vault queues a cancel
///         that reaches an approved epoch and applies it when that epoch is claimed, in the same callback.
contract VaultCancelTest is VaultBaseTest {
    using CastLib for address;

    Account internal carol;
    Account internal dave;

    function setUp() public override {
        super.setUp();
        carol = makeAccount("carol");
        dave = makeAccount("dave");
    }

    // ---------------------------------------------------------------------------------------------
    // Who may cancel, and when
    // ---------------------------------------------------------------------------------------------

    function test_cancelRequest_ownerRefundsTheWholeDeposit() public {
        _shieldAndJoin(alice, 100e6);
        _shieldAndJoin(bob, 50e6);
        _dispatchAndRequest(depositBatcher, 1);

        vm.prank(owner);
        depositBatcher.cancelRequest(1);
        _notifyDeposit(address(depositBatcher));

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Canceled);

        vm.prank(alice.addr);
        depositBatcher.quit(1);
        vm.prank(bob.addr);
        depositBatcher.quit(1);
        assertEq(_balanceOf(alice, cUsdc), 100e6);
        assertEq(_balanceOf(bob, cUsdc), 50e6);
    }

    function test_cancelRequest_ownerRefundsTheWholeRedemption() public {
        _depositAndClaim(alice, 100e6);

        _sendAndCall(alice, cShare, address(redeemBatcher), 40e6);
        _dispatchAndRequest(redeemBatcher, 1);
        assertEq(vault.pendingRedeemRequest(0, address(redeemBatcher)), 40e6 * SHARE_RATE);

        vm.prank(owner);
        redeemBatcher.cancelRequest(1);
        _notifyRedeem(address(redeemBatcher));

        // The vault returns the 40e18 shares, which the batcher wraps back into 40 cShare for Alice to quit with
        _settle(redeemBatcher, 1);
        _assertState(redeemBatcher, 1, BatcherConfidential.BatchState.Canceled);

        vm.prank(alice.addr);
        redeemBatcher.quit(1);
        assertEq(_balanceOf(alice, cShare), 100e6);
        assertEq(IERC20(shareToken).balanceOf(address(redeemBatcher)), 0);
    }

    function test_cancelRequest_anyoneFromTheDeadline() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        uint256 cancelableAt = block.timestamp + CALLBACK_DEADLINE;
        assertEq(depositBatcher.cancelableAt(1), cancelableAt);

        vm.warp(cancelableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.CancelTooEarly.selector, 1, cancelableAt));
        vm.prank(bob.addr);
        depositBatcher.cancelRequest(1);

        vm.warp(cancelableAt);
        vm.prank(bob.addr);
        depositBatcher.cancelRequest(1);
        _notifyDeposit(address(depositBatcher));

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Canceled);
        vm.prank(alice.addr);
        depositBatcher.quit(1);
        assertEq(_balanceOf(alice, cUsdc), 100e6);
    }

    function test_cancelRequest_deadlineRunsFromTheRequest() public {
        _shieldAndJoin(alice, 100e6);
        vm.warp(block.timestamp + MIN_BATCH_AGE);
        depositBatcher.dispatchBatch();
        uint256 dispatchedAt = block.timestamp;

        // The first callback comes late: the manager's time only starts once the request reaches the vault
        vm.warp(block.timestamp + CALLBACK_DEADLINE + 1 days);
        (uint64 cleartext, bytes memory proof) = _publicDecrypt(depositBatcher.unwrapRequestId(1));
        depositBatcher.dispatchBatchCallback(1, cleartext, proof);
        uint256 requestedAt = block.timestamp;

        assertEq(depositBatcher.batchDispatchedAt(1), dispatchedAt);
        assertEq(depositBatcher.requestedAt(1), requestedAt);
        assertEq(depositBatcher.batchCallbackDeadline(1), requestedAt - dispatchedAt + CALLBACK_DEADLINE);

        vm.expectRevert(
            abi.encodeWithSelector(VaultBatcher.CancelTooEarly.selector, 1, requestedAt + CALLBACK_DEADLINE)
        );
        vm.prank(bob.addr);
        depositBatcher.cancelRequest(1);
    }

    function test_cancelRequest_beforeTheRequestCancelsTheBatch() public {
        _shieldAndJoin(alice, 100e6);
        vm.warp(block.timestamp + MIN_BATCH_AGE);
        depositBatcher.dispatchBatch();
        uint256 cancelableAt = block.timestamp + CALLBACK_DEADLINE;
        assertEq(depositBatcher.cancelableAt(1), cancelableAt);

        // The vault has not taken the request (it may be refusing it): anyone may cancel the batch from the
        // deadline, counted from the dispatch, and the owner at any time
        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.CancelTooEarly.selector, 1, cancelableAt));
        vm.prank(carol.addr);
        depositBatcher.cancelRequest(1);
        vm.prank(owner);
        depositBatcher.cancelRequest(1);

        // The callback then cancels the batch instead of requesting it
        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Canceled);
        assertFalse(depositBatcher.requested(1));
        assertEq(vault.pendingDepositRequest(0, address(depositBatcher)), 0);
        vm.prank(alice.addr);
        depositBatcher.quit(1);
        assertEq(_balanceOf(alice, cUsdc), 100e6);
    }

    // ---------------------------------------------------------------------------------------------
    // Split settlements
    // ---------------------------------------------------------------------------------------------

    function test_split_queuedCancelAfterPartialApproval() public {
        _shieldAndJoin(alice, 60e6);
        _shieldAndJoin(bob, 40e6);
        _dispatchAndRequest(depositBatcher, 1);

        // The manager approves 75 of the 100 and issues the shares, but nobody notifies the vault yet
        _approveDeposits(75e6);
        _issueShares();

        // A cancel now reaches an approved epoch: the hub queues it, and nothing comes back yet
        vm.warp(block.timestamp + CALLBACK_DEADLINE);
        vm.prank(carol.addr);
        depositBatcher.cancelRequest(1);
        assertEq(vault.claimableCancelDepositRequest(0, address(depositBatcher)), 0);

        // Claiming the epoch applies the queued cancel: one callback fulfills 75 and cancels 25
        _notifyDeposit(address(depositBatcher));
        assertEq(vault.pendingDepositRequest(0, address(depositBatcher)), 0);
        assertEq(vault.maxMint(address(depositBatcher)), 75e6 * SHARE_RATE);
        assertEq(vault.claimableCancelDepositRequest(0, address(depositBatcher)), 25e6);

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(depositBatcher.exchangeRate(1), 0.75e9);
        assertEq(depositBatcher.refundRate(1), 0.25e9);

        depositBatcher.claim(1, alice.addr);
        depositBatcher.claim(1, bob.addr);
        assertEq(_balanceOf(alice, cShare), 45e6);
        assertEq(_balanceOf(alice, cUsdc), 15e6);
        assertEq(_balanceOf(bob, cShare), 30e6);
        assertEq(_balanceOf(bob, cUsdc), 10e6);
    }

    function test_split_queuedCancelOnARedemption() public {
        _depositAndClaim(alice, 100e6);
        _sendAndCall(alice, cShare, address(redeemBatcher), 100e6);
        _dispatchAndRequest(redeemBatcher, 1);

        _approveRedeems(60e18); // 60 cShare, in the share token's 18 decimals
        _revokeShares();

        vm.warp(block.timestamp + CALLBACK_DEADLINE);
        vm.prank(carol.addr);
        redeemBatcher.cancelRequest(1);
        _notifyRedeem(address(redeemBatcher));

        _settle(redeemBatcher, 1);
        _assertState(redeemBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(redeemBatcher.refundRate(1), 0.4e9);

        // 60 shares redeemed at price 1 and the other 40 back, wrapped into cShare again
        redeemBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cUsdc), 60e6);
        assertEq(_balanceOf(alice, cShare), 40e6);
        assertEq(IERC20(shareToken).balanceOf(address(redeemBatcher)), 0);
    }

    function test_split_cancelAfterANotifiedPartialFill() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        _fulfillDeposits(60e6);

        // The fulfilled part is already with the vault, so the cancel takes the pending rest right away
        vm.prank(owner);
        depositBatcher.cancelRequest(1);
        assertEq(vault.claimableCancelDepositRequest(0, address(depositBatcher)), 40e6);

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);

        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cShare), 60e6);
        assertEq(_balanceOf(alice, cUsdc), 40e6);
    }

    /// @dev A Centrifuge v3.3 limitation out of the batcher's reach, pinned here so that a fix upstream shows: with
    ///      hub and spoke on one chain, a manager's force-cancel queued behind an approval blocks the request until
    ///      the manager approves the rest
    function test_managerForceCancel_queuedBehindAnApprovalWaitsForTheRest() public {
        // Batch 1 is cancelled once, which lets the manager force-cancel the batcher's later requests
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        vm.prank(owner);
        depositBatcher.cancelRequest(1);
        _settle(depositBatcher, 1);

        // Batch 2: the manager approves 30 of the 100 and force-cancels the rest, queued behind the approval
        _shieldAndJoin(bob, 100e6);
        _dispatchAndRequest(depositBatcher, 2);
        _approveDeposits(30e6);
        _issueShares();
        bytes32 investor = address(depositBatcher).toBytes32();
        _managerCall(BatchRequestManagerCallLib.forceCancelDepositRequest(scId, investor, assetId, manager), GAS);

        // The vault refuses a cancellation its controller did not ask for, so the approved epoch cannot land
        uint32 claims = batchRequestManager.maxDepositClaims(poolId, scId, investor, assetId);
        vm.prank(manager);
        vm.expectRevert(IAsyncRequestManager.NoPendingRequest.selector);
        batchRequestManager.notifyDeposit{value: GAS}(
            poolId, scId, assetId, RequestId.wrap(uint256(investor)), claims, manager
        );

        // and the hub refuses the controller's own cancellation behind the queued one, even past the deadline
        vm.warp(depositBatcher.cancelableAt(2));
        vm.expectRevert(IBatchRequestManager.CancellationQueued.selector);
        vm.prank(carol.addr);
        depositBatcher.cancelRequest(2);

        (uint64 cleartext, bytes memory proof) = _publicDecrypt(depositBatcher.unwrapRequestId(2));
        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.RequestNotSettled.selector, 2));
        depositBatcher.dispatchBatchCallback(2, cleartext, proof);

        // Only the manager can clear it: approving the rest leaves the queued cancel nothing to return
        _approveDeposits(70e6);
        _issueShares();
        _notifyDeposit(address(depositBatcher));
        _settle(depositBatcher, 2);
        _assertState(depositBatcher, 2, BatcherConfidential.BatchState.Finalized);
        assertEq(depositBatcher.refundRate(2), 0);
        depositBatcher.claim(2, bob.addr);
        assertEq(_balanceOf(bob, cShare), 100e6);
    }

    function test_split_refundsNeverReachIntoOtherDeposits() public {
        // Amounts that do not divide evenly, so that every rate and refund rounds
        _shieldAndJoin(alice, 33_333_333);
        _shieldAndJoin(bob, 66_666_667);
        _dispatchAndRequest(depositBatcher, 1);
        _approveDeposits(70_000_001);
        _issueShares();

        // Carol and Dave join the next batch while batch 1 settles
        _shieldAndJoin(carol, 30e6);
        _shieldAndJoin(dave, 20e6);

        vm.warp(block.timestamp + CALLBACK_DEADLINE);
        depositBatcher.cancelRequest(1);
        _notifyDeposit(address(depositBatcher));
        _settle(depositBatcher, 1);

        depositBatcher.claim(1, alice.addr);
        depositBatcher.claim(1, bob.addr);
        uint256 refunded = _balanceOf(alice, cUsdc) + _balanceOf(bob, cUsdc);
        assertLe(refunded, 100e6 - 70_000_001);
        assertGe(refunded, 100e6 - 70_000_001 - 2);

        // The open batch kept every unit: Dave quits whole, and batch 2 dispatches with Carol's 30
        vm.prank(dave.addr);
        depositBatcher.quit(2);
        assertEq(_balanceOf(dave, cUsdc), 20e6);
        assertEq(_dispatchAndRequest(depositBatcher, 2), 30e6);
    }

    function test_split_refundIsPaidOnce() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        _fulfillDeposits(60e6);
        vm.prank(owner);
        depositBatcher.cancelRequest(1);
        _settle(depositBatcher, 1);

        depositBatcher.claim(1, alice.addr);
        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cShare), 60e6);
        assertEq(_balanceOf(alice, cUsdc), 40e6);
    }

    // ---------------------------------------------------------------------------------------------
    // Refund-only settlements
    // ---------------------------------------------------------------------------------------------

    function test_refundOnly_fillUnderTheMinimum() public {
        _shieldAndJoin(alice, 60e6);
        _shieldAndJoin(bob, 40e6);
        _dispatchAndRequest(depositBatcher, 1);

        // The manager approves 0.5 USDC of the 100 before the request is cancelled
        _approveDeposits(0.5e6);
        _issueShares();
        vm.warp(block.timestamp + CALLBACK_DEADLINE);
        depositBatcher.cancelRequest(1);
        _notifyDeposit(address(depositBatcher));

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(depositBatcher.exchangeRate(1), 0);
        assertEq(depositBatcher.refundRate(1), 0.995e9);
        // The 0.5 shares the vault issued for the fill stay claimable there
        assertEq(vault.maxMint(address(depositBatcher)), 0.5e6 * SHARE_RATE);
        assertEq(IERC20(shareToken).balanceOf(address(depositBatcher)), 0);

        depositBatcher.claim(1, alice.addr);
        depositBatcher.claim(1, bob.addr);
        assertEq(_balanceOf(alice, cShare), 0);
        assertEq(_balanceOf(alice, cUsdc), 59.7e6);
        assertEq(_balanceOf(bob, cUsdc), 39.8e6);
        assertTrue(depositBatcher.refunded(1, alice.addr));

        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cUsdc), 59.7e6);

        // The batcher is free again, and the 0.5 shares the vault issued go to the next batch's output
        _shieldAndJoin(carol, 10e6);
        _dispatchAndRequest(depositBatcher, 2);
        _fulfillDeposits(10e6);
        _settle(depositBatcher, 2);
        depositBatcher.claim(2, carol.addr);
        assertEq(_balanceOf(carol, cShare), 10.5e6);
        assertEq(vault.maxMint(address(depositBatcher)), 0);
    }

    function test_refundOnly_redemptionFillUnderTheMinimum() public {
        _depositAndClaim(alice, 100e6);
        _depositAndClaim(bob, 10e6);
        _sendAndCall(alice, cShare, address(redeemBatcher), 100e6);
        _dispatchAndRequest(redeemBatcher, 1);

        // The manager approves 0.5 of the 100 shares before the request is cancelled
        _approveRedeems(0.5e18);
        _revokeShares();
        vm.warp(block.timestamp + CALLBACK_DEADLINE);
        redeemBatcher.cancelRequest(1);
        _notifyRedeem(address(redeemBatcher));

        _settle(redeemBatcher, 1);
        _assertState(redeemBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(redeemBatcher.exchangeRate(1), 0);
        assertEq(redeemBatcher.refundRate(1), 0.995e9);
        // The 0.5 USDC the vault paid for the fill stays claimable there
        assertEq(vault.maxWithdraw(address(redeemBatcher)), 0.5e6);
        assertEq(usdc.balanceOf(address(redeemBatcher)), 0);

        redeemBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cShare), 99.5e6);
        assertEq(_balanceOf(alice, cUsdc), 0);

        // The next redemption claims it with its own output
        _sendAndCall(bob, cShare, address(redeemBatcher), 10e6);
        _dispatchAndRequest(redeemBatcher, 2);
        _fulfillRedeems(10e18);
        _settle(redeemBatcher, 2);
        redeemBatcher.claim(2, bob.addr);
        assertEq(_balanceOf(bob, cUsdc), 10.5e6);
        assertEq(vault.maxWithdraw(address(redeemBatcher)), 0);
    }

    function test_refundOnly_dustAtTheVaultDoesNotStopAWholeCancel() public {
        // Batch 1 settles refund-only and leaves its 0.5-share fill at the vault
        _shieldAndJoin(alice, 60e6);
        _shieldAndJoin(bob, 40e6);
        _dispatchAndRequest(depositBatcher, 1);
        _approveDeposits(0.5e6);
        _issueShares();
        vm.warp(block.timestamp + CALLBACK_DEADLINE);
        depositBatcher.cancelRequest(1);
        _notifyDeposit(address(depositBatcher));
        _settle(depositBatcher, 1);
        assertEq(vault.maxMint(address(depositBatcher)), 0.5e6 * SHARE_RATE);

        // Batch 2 is cancelled whole: that dust is claimable at the vault, yet the batch cancels, not splits
        _shieldAndJoin(carol, 10e6);
        _dispatchAndRequest(depositBatcher, 2);
        vm.prank(owner);
        depositBatcher.cancelRequest(2);
        _notifyDeposit(address(depositBatcher));
        _settle(depositBatcher, 2);
        _assertState(depositBatcher, 2, BatcherConfidential.BatchState.Canceled);

        vm.prank(carol.addr);
        depositBatcher.quit(2);
        assertEq(_balanceOf(carol, cUsdc), 10e6);
        assertEq(vault.maxMint(address(depositBatcher)), 0.5e6 * SHARE_RATE);
        assertEq(IERC20(shareToken).balanceOf(address(depositBatcher)), 0);

        // Batch 3 fills, and claims the dust with its own output
        _shieldAndJoin(dave, 20e6);
        _dispatchAndRequest(depositBatcher, 3);
        _fulfillDeposits(20e6);
        _settle(depositBatcher, 3);
        depositBatcher.claim(3, dave.addr);
        assertEq(_balanceOf(dave, cShare), 20.5e6);
        assertEq(vault.maxMint(address(depositBatcher)), 0);
    }

    function test_refundOnly_fillTooSmallForAnExchangeRate() public {
        // At 1,000,000 USDC a share, 1 USDC buys one millionth of a share: 1 cShare unit, for 2,000 deposited
        _setSharePrice(1e24);
        _shieldAndJoin(alice, 2000e6);
        _dispatchAndRequest(depositBatcher, 1);
        _approveDeposits(1e6);
        _issueShares();
        vm.warp(block.timestamp + CALLBACK_DEADLINE);
        depositBatcher.cancelRequest(1);
        _notifyDeposit(address(depositBatcher));

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(depositBatcher.exchangeRate(1), 0);

        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cUsdc), 1999e6);
    }

    function test_refundOnly_fillTheVaultPaidNothingFor() public {
        // At 2e12 USDC a share, the smallest fill issues no share at all
        _setSharePrice(2e30);
        _shieldAndJoin(alice, 2e6);
        _dispatchAndRequest(depositBatcher, 1);
        _approveDeposits(1);
        _issueShares();
        vm.warp(block.timestamp + CALLBACK_DEADLINE);
        depositBatcher.cancelRequest(1);
        _notifyDeposit(address(depositBatcher));
        assertEq(vault.maxMint(address(depositBatcher)), 0);
        assertEq(vault.claimableCancelDepositRequest(0, address(depositBatcher)), 2e6 - 1);

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cUsdc), 2e6 - 1);
    }

    function test_queuedCancel_fullApprovalSettlesWhole() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        _approveDeposits(100e6);
        _issueShares();

        // The cancel is queued behind an epoch that approved everything: it finds nothing left to cancel
        vm.warp(block.timestamp + CALLBACK_DEADLINE);
        vm.prank(carol.addr);
        depositBatcher.cancelRequest(1);
        _notifyDeposit(address(depositBatcher));

        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(depositBatcher.refundRate(1), 0);
        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cShare), 100e6);
        assertEq(_balanceOf(alice, cUsdc), 0);
    }
}
