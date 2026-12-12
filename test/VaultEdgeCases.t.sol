// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";

import {VaultBatcher} from "../src/VaultBatcher.sol";
import {ConfidentialShareWrapper} from "../src/ConfidentialShareWrapper.sol";

import {VaultBaseTest} from "./VaultBase.t.sol";

/// @notice What reaches the batcher from outside its own flow, and what it shows to the outside:
///
///         tokens sent to the batcher       add to the next output, unless they would overflow its exchange rate
///         earlier dust at the vault        does not count as a later batch's fill
///         a batch that sat empty           gives later users {minBatchAge} from its first deposit
///         a frozen account                 cannot move its cShare: the wrapper applies the share token's rules
contract VaultEdgeCasesTest is VaultBaseTest {
    Account internal carol;
    Account internal eve;

    function setUp() public override {
        super.setUp();
        carol = makeAccount("carol");
        eve = makeAccount("eve");
    }

    // ---------------------------------------------------------------------------------------------
    // Tokens sent to the batcher
    // ---------------------------------------------------------------------------------------------

    function test_donation_addsToTheOutput() public {
        _depositAndClaim(alice, 100e6);
        _sendAndCall(alice, cShare, address(redeemBatcher), 10e6);
        _dispatchAndRequest(redeemBatcher, 1);
        _fulfillRedeems(10e18);

        usdc.mint(address(redeemBatcher), 5e6);
        _settle(redeemBatcher, 1);
        redeemBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cUsdc), 15e6);
    }

    function test_donation_tooLargeForTheExchangeRateGoesToTheOwner() public {
        _depositAndClaim(alice, 100e6);
        // One share: its exchange rate overflows uint64 past about 1.845e16 USDC units of output
        _sendAndCall(alice, cShare, address(redeemBatcher), 1e6);
        _dispatchAndRequest(redeemBatcher, 1);
        _fulfillRedeems(1e18);

        uint256 donation = 2e16;
        usdc.mint(address(redeemBatcher), donation);
        _settle(redeemBatcher, 1);
        _assertState(redeemBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(usdc.balanceOf(owner), donation);
        assertEq(redeemBatcher.exchangeRate(1), 1e9);

        redeemBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cUsdc), 1e6);
    }

    function test_donation_aRefundOnlyBatchLeavesItForTheNext() public {
        _depositAndClaim(alice, 100e6);
        _sendAndCall(alice, cShare, address(redeemBatcher), 10e6);
        _dispatchAndRequest(redeemBatcher, 1);

        // A write-off: the vault pays nothing for the shares, and the donation is too large to pay out
        _setSharePrice(0);
        _fulfillRedeems(10e18);
        usdc.mint(address(redeemBatcher), 2e17);

        _settle(redeemBatcher, 1);
        _assertState(redeemBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(redeemBatcher.exchangeRate(1), 0);
        assertEq(usdc.balanceOf(owner), 0);
        assertEq(usdc.balanceOf(address(redeemBatcher)), 2e17);
    }

    // ---------------------------------------------------------------------------------------------
    // Earlier dust at the vault
    // ---------------------------------------------------------------------------------------------

    function test_dust_aForeignRequestDoesNotHoldABatchFilledAtTwoPrices() public {
        // Batch 1 settles refund-only and leaves 0.5 shares at the vault
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        _approveDeposits(0.5e6);
        _issueShares();
        vm.warp(block.timestamp + CALLBACK_DEADLINE);
        depositBatcher.cancelRequest(1);
        _notifyDeposit(address(depositBatcher));
        _settle(depositBatcher, 1);
        assertEq(vault.maxMint(address(depositBatcher)), 0.5e6 * SHARE_RATE);

        // Batch 2 is filled in two parts at two prices; Eve requests 1 wei behind the second approval
        _shieldAndJoin(carol, 100e6);
        _dispatchAndRequest(depositBatcher, 2);
        _setSharePrice(1.1e18);
        _fulfillDeposits(40e6);
        _setSharePrice(1.3e18);
        _approveDeposits(60e6);
        _issueShares();
        _nextBlock();
        usdc.mint(eve.addr, 1);
        vm.startPrank(eve.addr);
        usdc.approve(address(vault), 1);
        vault.requestDeposit(1, address(depositBatcher), eve.addr);
        vm.stopPrank();
        _notifyDeposit(address(depositBatcher));
        assertEq(vault.pendingDepositRequest(0, address(depositBatcher)), 1);

        _settle(depositBatcher, 2);
        _assertState(depositBatcher, 2, BatcherConfidential.BatchState.Finalized);
        assertEq(vault.maxMint(address(depositBatcher)), 0);
        depositBatcher.claim(2, carol.addr);
        assertGt(_balanceOf(carol, cShare), 0);
    }

    // ---------------------------------------------------------------------------------------------
    // A batch that sat empty
    // ---------------------------------------------------------------------------------------------

    function test_batchAge_countsFromTheFirstJoin() public {
        uint256 openedAt = block.timestamp;
        vm.warp(openedAt + 10 * MIN_BATCH_AGE);
        assertEq(depositBatcher.batchReadyAt(1), openedAt + MIN_BATCH_AGE);

        _shieldAndJoin(alice, 100e6);
        uint256 readyAt = block.timestamp + MIN_BATCH_AGE;
        assertEq(depositBatcher.batchReadyAt(1), readyAt);
        assertEq(depositBatcher.batchCreatedAt(1), openedAt);

        // Nobody can dispatch the lone deposit at once: later users have the whole window to join it
        vm.expectRevert(abi.encodeWithSelector(VaultBatcher.BatchTooYoung.selector, 1, readyAt));
        depositBatcher.dispatchBatch();

        vm.warp(block.timestamp + MIN_BATCH_AGE / 2);
        _shieldAndJoin(bob, 50e6);
        assertEq(depositBatcher.batchReadyAt(1), readyAt);

        vm.warp(readyAt);
        depositBatcher.dispatchBatch();
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Dispatched);
    }

    // ---------------------------------------------------------------------------------------------
    // A frozen account
    // ---------------------------------------------------------------------------------------------

    function test_cShare_aFrozenAccountCannotMoveIt() public {
        _depositAndClaim(alice, 100e6);
        vm.prank(address(root));
        freezeOnlyHook.freeze(shareToken, alice.addr);

        _nextBlock();
        (externalEuint64 encrypted, bytes memory inputProof) = encryptUint64(100e6, alice.addr, address(cShare));
        vm.expectRevert(
            abi.encodeWithSelector(ConfidentialShareWrapper.TransferRestricted.selector, alice.addr, bob.addr)
        );
        vm.prank(alice.addr);
        cShare.confidentialTransfer(bob.addr, encrypted, inputProof);

        // Nor through the redeem batcher
        (encrypted, inputProof) = encryptUint64(100e6, alice.addr, address(cShare));
        vm.expectRevert(
            abi.encodeWithSelector(
                ConfidentialShareWrapper.TransferRestricted.selector, alice.addr, address(redeemBatcher)
            )
        );
        vm.prank(alice.addr);
        cShare.confidentialTransferAndCall(address(redeemBatcher), encrypted, inputProof, "");
    }

    function test_cShare_aClaimWaitsWhileTheAccountIsFrozen() public {
        _shieldAndJoin(alice, 100e6);
        _dispatchAndRequest(depositBatcher, 1);
        _fulfillDeposits(100e6);
        _settle(depositBatcher, 1);

        vm.prank(address(root));
        freezeOnlyHook.freeze(shareToken, alice.addr);
        vm.expectRevert(
            abi.encodeWithSelector(
                ConfidentialShareWrapper.TransferRestricted.selector, address(depositBatcher), alice.addr
            )
        );
        depositBatcher.claim(1, alice.addr);

        vm.prank(address(root));
        freezeOnlyHook.unfreeze(shareToken, alice.addr);
        depositBatcher.claim(1, alice.addr);
        assertEq(_balanceOf(alice, cShare), 100e6);
        assertEq(IERC20(shareToken).balanceOf(address(cShare)), 100e18);
    }
}
