// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {euint64} from "encrypted-types/EncryptedTypes.sol";
import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";

import {VaultBaseTest} from "./VaultBase.t.sol";

/// @notice The whole life of a position: users shield USDC, deposit it through the confidential vault into the
///         Centrifuge pool, the pool earns yield, users redeem part of their shares, and unshield the USDC.
contract VaultE2ETest is VaultBaseTest {
    function test_e2e_depositEarnRedeemUnshield() public {
        // 1. Alice and Bob shield USDC (public) and join the deposit batch with encrypted amounts (private)
        _shieldAndJoin(alice, 600e6);
        _shieldAndJoin(bob, 400e6);
        assertEq(
            _userDecrypt(alice, euint64.unwrap(depositBatcher.deposits(1, alice.addr)), address(depositBatcher)), 600e6
        );
        assertEq(_balanceOf(alice, cUSDC), 0);

        // 2. The batch is dispatched: only its aggregate is decrypted, and requested from the vault as one investor
        assertEq(_dispatchAndRequest(depositBatcher, 1), 1000e6);
        assertFalse(_acl.isAllowedForDecryption(euint64.unwrap(depositBatcher.deposits(1, alice.addr))));
        assertEq(vault.pendingDepositRequest(0, address(depositBatcher)), 1000e6);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Dispatched);

        // 3. The pool manager approves the deposit and issues shares at price 1; the batcher claims them
        _fulfillDeposits(1000e6);
        _settle(depositBatcher, 1);
        _assertState(depositBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(depositBatcher.exchangeRate(1), 1e9); // 1 cShare per cUSDC

        // 4. Each user claims their encrypted shares
        depositBatcher.claim(1, alice.addr);
        depositBatcher.claim(1, bob.addr);
        assertEq(_balanceOf(alice, cShare), 600e6);
        assertEq(_balanceOf(bob, cShare), 400e6);

        // 5. The pool earns 10%
        _setSharePrice(1.1e18);

        // 6. Alice redeems half her shares, Bob a quarter
        _sendAndCall(alice, cShare, address(redeemBatcher), 300e6);
        _sendAndCall(bob, cShare, address(redeemBatcher), 100e6);
        assertEq(_dispatchAndRequest(redeemBatcher, 1), 400e6);
        assertEq(vault.pendingRedeemRequest(0, address(redeemBatcher)), 400e6 * SHARE_RATE);

        // 7. The pool manager approves the redemption and revokes the shares at price 1.1; the batcher claims the USDC
        _fulfillRedeems(uint128(400e6 * SHARE_RATE));
        _settle(redeemBatcher, 1);
        _assertState(redeemBatcher, 1, BatcherConfidential.BatchState.Finalized);
        assertEq(redeemBatcher.exchangeRate(1), 1.1e9); // 1.1 cUSDC per cShare

        // 8. Each user claims their encrypted USDC, yield included, and keeps the rest of their shares
        redeemBatcher.claim(1, alice.addr);
        redeemBatcher.claim(1, bob.addr);
        assertEq(_balanceOf(alice, cUSDC), 330e6);
        assertEq(_balanceOf(bob, cUSDC), 110e6);
        assertEq(_balanceOf(alice, cShare), 300e6);
        assertEq(_balanceOf(bob, cShare), 300e6);

        // 9. Both unshield their cUSDC back into USDC
        _unshieldAll(alice);
        _unshieldAll(bob);
        assertEq(usdc.balanceOf(alice.addr), 330e6);
        assertEq(usdc.balanceOf(bob.addr), 110e6);
    }

    /// @dev `user` unwraps their whole cUSDC balance: the amount is decrypted publicly and the USDC released
    function _unshieldAll(Account memory user) internal {
        euint64 balance = cUSDC.confidentialBalanceOf(user.addr);
        vm.prank(user.addr);
        bytes32 unwrapId = cUSDC.unwrap(user.addr, user.addr, balance);
        (uint64 cleartext, bytes memory proof) = _publicDecrypt(unwrapId);
        cUSDC.finalizeUnwrap(unwrapId, cleartext, proof);
    }
}
