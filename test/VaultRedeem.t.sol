// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";

import {VaultBaseTest} from "./VaultBase.t.sol";

/// @notice Users join the redeem batcher with encrypted shares (cShare), the batcher redeems the aggregate from the
///         Centrifuge vault, and users claim encrypted USDC (cUSDC). The whole cycle, step by step, is in
///         Vault.e2e.t.sol.
contract VaultRedeemTest is VaultBaseTest {
    function setUp() public override {
        super.setUp();

        // Alice and Bob deposited at share price 1: they hold 600 and 400 cShare
        _depositAndClaim(alice, 600e6);
        _depositAndClaim(bob, 400e6);
    }

    function test_redeem_requestsTheAggregateInShares() public {
        _sendAndCall(alice, cShare, address(redeemBatcher), 300e6);
        _sendAndCall(bob, cShare, address(redeemBatcher), 100e6);

        // 400 cShare unwrap into 400e18 shares, which the request moves from the batcher to the pool's escrow
        assertEq(_dispatchAndRequest(redeemBatcher, 1), 400e6);
        assertEq(vault.pendingRedeemRequest(0, address(redeemBatcher)), 400e6 * SHARE_RATE);
        assertEq(IERC20(shareToken).balanceOf(address(redeemBatcher)), 0);
        assertEq(cShare.inferredTotalSupply(), 600e6);
    }

    function test_redeem_atNonRoundPriceRoundsClaimsDown() public {
        _setSharePrice(1.234567891e18);
        _sendAndCall(alice, cShare, address(redeemBatcher), 100e6);
        _sendAndCall(bob, cShare, address(redeemBatcher), 33e6);
        _dispatchAndRequest(redeemBatcher, 1);
        _fulfillRedeems(uint128(133e6 * SHARE_RATE));
        _settle(redeemBatcher, 1);

        // 133 shares at 1.234567891 are worth 164.197529503... USDC; the vault rounds down, in the pool's favour, to
        // 164.197529. The batcher withdraws all of it: nothing is left claimable at the vault (redeeming `maxRedeem`
        // shares instead would round down twice and leave 0.000001 USDC there)
        uint256 proceeds = cUSDC.inferredTotalSupply();
        assertEq(proceeds, 164_197_529);
        assertEq(vault.maxWithdraw(address(redeemBatcher)), 0);
        assertEq(redeemBatcher.exchangeRate(1), 1_234_567_887); // 164.197529 / 133, rounded down

        redeemBatcher.claim(1, alice.addr);
        redeemBatcher.claim(1, bob.addr);
        uint256 aliceProceeds = _balanceOf(alice, cUSDC);
        uint256 bobProceeds = _balanceOf(bob, cUSDC);
        assertEq(aliceProceeds, 123_456_788); // 100 * 1.234567887, rounded down
        assertEq(bobProceeds, 40_740_740); // 33 * 1.234567887, rounded down
        assertLe(aliceProceeds + bobProceeds, proceeds);
    }

    function test_redeem_quitBeforeDispatchRefunds() public {
        _sendAndCall(alice, cShare, address(redeemBatcher), 300e6);
        assertEq(_balanceOf(alice, cShare), 300e6);

        vm.prank(alice.addr);
        redeemBatcher.quit(1);

        assertEq(_balanceOf(alice, cShare), 600e6);
    }
}
