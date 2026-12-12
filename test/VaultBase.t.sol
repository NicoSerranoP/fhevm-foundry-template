// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";

import {VaultBatcher} from "../src/VaultBatcher.sol";
import {DepositVaultBatcher} from "../src/DepositVaultBatcher.sol";
import {RedeemVaultBatcher} from "../src/RedeemVaultBatcher.sol";

import {CentrifugePoolTest} from "./utils/CentrifugePoolTest.sol";

/// @notice What every vault test shares: the deposit and redeem batchers over the Centrifuge pool
///         (CentrifugePoolTest), two users, and the steps of a batch's life:
///
///         users join            _shieldAndJoin (deposit), _sendAndCall (any side)
///         dispatch + request    _dispatchAndRequest: the aggregate is decrypted and requested from the vault
///         the pool manager      _fulfillDeposits / _fulfillRedeems: approve, issue or revoke, notify
///         settle                _settle: the batcher claims from the vault and the batch is Finalized
///         users claim           batcher.claim(batchId, account)
abstract contract VaultBaseTest is CentrifugePoolTest {
    uint256 internal constant MIN_BATCH_AGE = 1 hours;
    /// @dev How long the pool manager has to settle a request before anyone may cancel it
    uint256 internal constant CALLBACK_DEADLINE = 7 days;
    /// @dev The share token has 18 decimals and cShare 6: one cShare unit wraps 1e12 share units
    uint256 internal constant SHARE_RATE = 1e12;
    /// @dev The least value a batch puts through the vault: 1 USDC
    uint256 internal constant MIN_ASSETS = 1e6;

    DepositVaultBatcher internal depositBatcher;
    RedeemVaultBatcher internal redeemBatcher;

    address internal owner = makeAddr("owner");
    Account internal alice;
    Account internal bob;

    function setUp() public virtual override {
        super.setUp();

        depositBatcher =
            new DepositVaultBatcher(vault, cUsdc, cShare, MIN_BATCH_AGE, CALLBACK_DEADLINE, MIN_ASSETS, owner);
        redeemBatcher =
            new RedeemVaultBatcher(vault, cShare, cUsdc, MIN_BATCH_AGE, CALLBACK_DEADLINE, MIN_ASSETS, owner);

        alice = makeAccount("alice");
        bob = makeAccount("bob");
    }

    // ---------------------------------------------------------------------------------------------
    // Users
    // ---------------------------------------------------------------------------------------------

    /// @dev `user` shields `amount` USDC and joins the open deposit batch with all of it
    function _shieldAndJoin(Account memory user, uint64 amount) internal {
        _shieldUsdc(user.addr, amount);
        _sendAndCall(user, cUsdc, address(depositBatcher), amount);
    }

    /// @dev `user` goes through a whole deposit batch of their own and claims: at share price 1, `amount` cShare
    function _depositAndClaim(Account memory user, uint64 amount) internal {
        uint256 batchId = depositBatcher.currentBatchId();
        _shieldAndJoin(user, amount);
        _dispatchAndRequest(depositBatcher, batchId);
        _fulfillDeposits(amount);
        _settle(depositBatcher, batchId);
        depositBatcher.claim(batchId, user.addr);
    }

    // ---------------------------------------------------------------------------------------------
    // Batches
    // ---------------------------------------------------------------------------------------------

    /// @dev Waits out the batch age, dispatches, and runs the first callback: the vault request
    function _dispatchAndRequest(VaultBatcher batcher, uint256 batchId) internal returns (uint64 aggregate) {
        vm.warp(block.timestamp + MIN_BATCH_AGE);
        _nextBlock();
        batcher.dispatchBatch();

        _nextBlock();
        bytes memory proof;
        (aggregate, proof) = _publicDecrypt(batcher.unwrapRequestId(batchId));
        batcher.dispatchBatchCallback(batchId, aggregate, proof);
        assertTrue(batcher.requested(batchId));
    }

    /// @dev The second callback, with the same KMS answer: claims from the vault once it fulfilled the request
    function _settle(VaultBatcher batcher, uint256 batchId) internal {
        _nextBlock();
        (uint64 cleartext, bytes memory proof) = _publicDecrypt(batcher.unwrapRequestId(batchId));
        batcher.dispatchBatchCallback(batchId, cleartext, proof);
    }

    function _assertState(VaultBatcher batcher, uint256 batchId, BatcherConfidential.BatchState state) internal view {
        assertEq(uint8(batcher.batchState(batchId)), uint8(state));
    }

    // ---------------------------------------------------------------------------------------------
    // Pool manager
    // ---------------------------------------------------------------------------------------------

    /// @dev Fulfills `assets` of the deposit batcher's request at the current share price
    function _fulfillDeposits(uint128 assets) internal {
        _approveDeposits(assets);
        _issueShares();
        _notifyDeposit(address(depositBatcher));
    }

    /// @dev Fulfills `shares` (18 decimals) of the redeem batcher's request at the current share price
    function _fulfillRedeems(uint128 shares) internal {
        _approveRedeems(shares);
        _revokeShares();
        _notifyRedeem(address(redeemBatcher));
    }
}
