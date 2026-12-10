// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {euint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";

import {VaultBaseTest} from "./VaultBase.t.sol";

/// @notice Users shield USDC, join the deposit batcher with encrypted amounts, the batcher deposits the aggregate
///         into the Centrifuge vault, and users claim encrypted shares (cShare). The whole cycle, step by step,
///         is in Vault.e2e.t.sol.
contract VaultDepositTest is VaultBaseTest {
    function test_deposit_decryptsOnlyTheAggregate() public {
        _shieldAndJoin(alice, 600e6);
        _shieldAndJoin(bob, 400e6);
        _dispatchAndRequest(depositBatcher, 1);
        _fulfillDeposits(1000e6);
        _settle(depositBatcher, 1);
        depositBatcher.claim(1, alice.addr);
        depositBatcher.claim(1, bob.addr);

        assertTrue(_acl.isAllowedForDecryption(depositBatcher.unwrapRequestId(1)));
        assertFalse(_acl.isAllowedForDecryption(euint64.unwrap(depositBatcher.deposits(1, alice.addr))));
        assertFalse(_acl.isAllowedForDecryption(euint64.unwrap(depositBatcher.deposits(1, bob.addr))));
        assertFalse(_acl.isAllowedForDecryption(euint64.unwrap(cShare.confidentialBalanceOf(alice.addr))));
        assertFalse(_acl.isAllowedForDecryption(euint64.unwrap(cShare.confidentialBalanceOf(bob.addr))));
    }

    function test_deposit_atNonRoundPriceRoundsClaimsDown() public {
        _setSharePrice(1.03e18);
        _shieldAndJoin(alice, 100e6);
        _shieldAndJoin(bob, 33e6);
        _dispatchAndRequest(depositBatcher, 1);
        _fulfillDeposits(133e6);
        _settle(depositBatcher, 1);

        // 133 USDC buy 129.126213592... shares: cShare keeps 6 of their 18 decimals, the rest stays as dust
        uint256 wrapped = cShare.inferredTotalSupply();
        assertEq(wrapped, 129_126_213);
        assertLt(IERC20(shareToken).balanceOf(address(depositBatcher)), SHARE_RATE);

        depositBatcher.claim(1, alice.addr);
        depositBatcher.claim(1, bob.addr);
        uint256 aliceShares = _balanceOf(alice, cShare);
        uint256 bobShares = _balanceOf(bob, cShare);
        assertEq(aliceShares, 97_087_378); // 100 / 1.03, rounded down
        assertEq(bobShares, 32_038_834); // 33 / 1.03, rounded down
        assertLe(aliceShares + bobShares, wrapped);
    }

    function test_deposit_quitBeforeDispatchRefunds() public {
        _shieldAndJoin(alice, 100e6);

        vm.prank(alice.addr);
        depositBatcher.quit(1);

        assertEq(_balanceOf(alice, cUSDC), 100e6);
    }
}
