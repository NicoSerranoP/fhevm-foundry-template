// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {FheType} from "forge-fhevm/fhevm-host/contracts/shared/FheType.sol";
import {Vm} from "forge-std/Vm.sol";

import {VaultBatcher} from "../src/VaultBatcher.sol";
import {DepositVaultBatcher} from "../src/DepositVaultBatcher.sol";

import {VaultBaseTest} from "./VaultBase.t.sol";
import {VaultBatcherConfidentialRouter} from "./utils/router/VaultBatcherConfidentialRouter.sol";
import {IVaultBatcherConfidentialRouter} from "./utils/router/interfaces/IVaultBatcherConfidentialRouter.sol";
import {ITokenWrapperRegistry} from "./utils/router/interfaces/ITokenWrapperRegistry.sol";

/// @dev Zama's token wrapper registry, as far as the router reads it: which wrappers are listed
contract WrapperRegistryMock is ITokenWrapperRegistry {
    mapping(address token => bool) public isConfidentialTokenValid;

    function list(address token) external {
        isConfidentialTokenValid[token] = true;
    }
}

/// @dev Joins a batcher for another account the way the router does, with a handle it may use and an empty proof,
///      and reports whether it may use the amount `join` returns in the same transaction. Joining for another
///      account matters: the beneficiary is allowed the joined amount anyway, the caller only by `join`'s grant.
contract HandleJoiner is ZamaEthereumConfig {
    function joinWithWholeBalance(VaultBatcher batcher, address beneficiary) external returns (bool) {
        IERC7984ERC20Wrapper token = batcher.fromToken();
        euint64 balance = token.confidentialBalanceOf(address(this));
        FHE.allowTransient(balance, address(batcher));
        token.setOperator(address(batcher), uint48(block.timestamp));
        euint64 joined = batcher.join(beneficiary, externalEuint64.wrap(euint64.unwrap(balance)), "");
        return FHE.isAllowed(joined, address(this));
    }
}

/// @notice The batchers joined through Zama's multi-vault router (test/utils/router, the source verified on Sepolia),
///         as Zama's vault SDK does for a vault group:
///
///         deposit group   one `confidentialTransferAndCall` of cUSDC to the router, whose callback splits it over
///                         the group's batchers (push). The router only accepts wrappers listed in Zama's registry.
///         redeem group    `router.join(legs, proof)`, pulling each leg's token from the user (pull).
///
///         Every vault in the group gets a leg; the target's is the amount and the others' an encrypted zero, all
///         encrypted by the user for the router in one input proof. The router calls each batcher's `join` with
///         the verified handle and an empty proof.
contract VaultRouterTest is VaultBaseTest {
    /// @dev The SDK's largest vault group
    uint256 internal constant GROUP_SIZE = 4;

    WrapperRegistryMock internal registry;
    VaultBatcherConfidentialRouter internal router;
    /// @dev Other batchers on the same cUSDC, standing in for the rest of a group (Zama's USDC vault batchers)
    DepositVaultBatcher[GROUP_SIZE - 1] internal decoys;

    function setUp() public override {
        super.setUp();

        registry = new WrapperRegistryMock();
        registry.list(address(cUsdc));
        router = new VaultBatcherConfidentialRouter(registry);
        for (uint256 i; i < decoys.length; i++) {
            decoys[i] =
                new DepositVaultBatcher(vault, cUsdc, cShare, MIN_BATCH_AGE, CALLBACK_DEADLINE, MIN_ASSETS, owner);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Through the router
    // ---------------------------------------------------------------------------------------------

    function test_router_pushJoinsTheTargetAndAZeroOnEveryDecoy() public {
        uint256 batchId = depositBatcher.currentBatchId();
        _shieldUsdc(alice.addr, 100e6);
        (address[] memory batchers, uint64[] memory amounts) = _group(100e6);
        (IVaultBatcherConfidentialRouter.Allocation[] memory legs, bytes memory proof) =
            _allocate(alice, batchers, amounts);

        getRecordedLogs();
        _pushToRouter(alice, 100e6, legs, proof);
        Vm.Log[] memory logs = getRecordedLogs();

        // The SDK confirms a group deposit by a Joined event for the user from every leg's batcher
        for (uint256 i; i < batchers.length; i++) {
            assertTrue(_joined(logs, batchers[i], batchId, alice.addr), "no Joined event from a leg's batcher");
        }
        assertEq(_depositOf(alice, depositBatcher, batchId), 100e6);
        for (uint256 i; i < decoys.length; i++) {
            assertEq(_depositOf(alice, decoys[i], batchId), 0);
        }
        assertEq(_balanceOf(alice, cUsdc), 0);
        assertEq(decrypt(cUsdc.confidentialBalanceOf(address(router))), 0, "the router keeps nothing");
    }

    function test_router_pullJoinsFromTheCallerAndLeavesTheRest() public {
        uint256 batchId = depositBatcher.currentBatchId();
        _shieldUsdc(alice.addr, 100e6);
        (IVaultBatcherConfidentialRouter.Allocation[] memory legs, bytes memory proof) =
            _allocate(alice, _pair(address(depositBatcher), address(decoys[0])), _amounts(60e6, 0));

        _nextBlock();
        vm.startPrank(alice.addr);
        cUsdc.setOperator(address(router), uint48(block.timestamp + 1 hours));
        router.join(legs, proof);
        vm.stopPrank();

        assertEq(_depositOf(alice, depositBatcher, batchId), 60e6);
        assertEq(_depositOf(alice, decoys[0], batchId), 0);
        assertEq(_balanceOf(alice, cUsdc), 40e6);
        assertEq(decrypt(cUsdc.confidentialBalanceOf(address(router))), 0, "the router keeps nothing");
    }

    function test_router_overAllocatedLegJoinsNothingAndIsSweptBack() public {
        uint256 batchId = depositBatcher.currentBatchId();
        _shieldUsdc(alice.addr, 100e6);
        // 80 allocated, 50 sent: the batcher's pull from the router moves an encrypted zero
        (IVaultBatcherConfidentialRouter.Allocation[] memory legs, bytes memory proof) =
            _allocate(alice, _pair(address(depositBatcher), address(decoys[0])), _amounts(80e6, 0));

        _pushToRouter(alice, 50e6, legs, proof);

        assertEq(_depositOf(alice, depositBatcher, batchId), 0);
        assertEq(_balanceOf(alice, cUsdc), 100e6, "the 50 sent are swept back");
        assertEq(decrypt(cUsdc.confidentialBalanceOf(address(router))), 0, "the router keeps nothing");
    }

    function test_router_rejectsLegsSomeoneElseEncrypted() public {
        _shieldUsdc(alice.addr, 100e6);
        // Bob's input proof, presented by alice: the router verifies every leg against its caller
        (IVaultBatcherConfidentialRouter.Allocation[] memory legs, bytes memory proof) =
            _allocate(bob, _pair(address(depositBatcher), address(decoys[0])), _amounts(100e6, 0));

        _nextBlock();
        vm.startPrank(alice.addr);
        cUsdc.setOperator(address(router), uint48(block.timestamp + 1 hours));
        vm.expectPartialRevert(INVALID_SIGNER);
        router.join(legs, proof);
        vm.stopPrank();
    }

    function test_router_depositSettlesAndClaimsLikeADirectJoin() public {
        uint256 batchId = depositBatcher.currentBatchId();
        _shieldUsdc(alice.addr, 100e6);
        (address[] memory batchers, uint64[] memory amounts) = _group(100e6);
        (IVaultBatcherConfidentialRouter.Allocation[] memory legs, bytes memory proof) =
            _allocate(alice, batchers, amounts);
        _pushToRouter(alice, 100e6, legs, proof);
        _shieldAndJoin(bob, 50e6);

        assertEq(_dispatchAndRequest(depositBatcher, batchId), 150e6, "the router's join counts in the aggregate");
        _fulfillDeposits(150e6);
        _settle(depositBatcher, batchId);
        _assertState(depositBatcher, batchId, BatcherConfidential.BatchState.Finalized);

        depositBatcher.claim(batchId, alice.addr);
        depositBatcher.claim(batchId, bob.addr);
        // Share price 1: one cShare unit per cUSDC unit
        assertEq(_balanceOf(alice, cShare), 100e6);
        assertEq(_balanceOf(bob, cShare), 50e6);
    }

    function test_router_aDecoyBatchOfZerosCancelsAtSettlement() public {
        DepositVaultBatcher decoy = decoys[0];
        uint256 batchId = decoy.currentBatchId();
        _shieldUsdc(alice.addr, 100e6);
        (address[] memory batchers, uint64[] memory amounts) = _group(100e6);
        (IVaultBatcherConfidentialRouter.Allocation[] memory legs, bytes memory proof) =
            _allocate(alice, batchers, amounts);
        _pushToRouter(alice, 100e6, legs, proof);

        // Only zeros joined: the aggregate is 0, so the batch is cancelled before it reaches the vault
        vm.warp(block.timestamp + MIN_BATCH_AGE);
        _nextBlock();
        decoy.dispatchBatch();
        _settle(decoy, batchId);
        _assertState(decoy, batchId, BatcherConfidential.BatchState.Canceled);
        assertFalse(decoy.requested(batchId));

        _nextBlock();
        vm.prank(alice.addr);
        decoy.quit(batchId);
        assertEq(_balanceOf(alice, cUsdc), 0, "the decoy held none of alice's cUSDC");
    }

    // ---------------------------------------------------------------------------------------------
    // join, called directly
    // ---------------------------------------------------------------------------------------------

    function test_join_pullsTheCallersInputAndCreditsTheBeneficiary() public {
        uint256 batchId = depositBatcher.currentBatchId();
        _shieldUsdc(alice.addr, 100e6);

        _nextBlock();
        (externalEuint64 encrypted, bytes memory proof) = encryptUint64(70e6, alice.addr, address(depositBatcher));
        vm.startPrank(alice.addr);
        cUsdc.setOperator(address(depositBatcher), uint48(block.timestamp + 1 hours));
        depositBatcher.join(bob.addr, encrypted, proof);
        vm.stopPrank();

        assertEq(_depositOf(bob, depositBatcher, batchId), 70e6);
        assertEq(_balanceOf(alice, cUsdc), 30e6);
    }

    function test_join_revertsOnTheZeroBeneficiary() public {
        vm.expectRevert(VaultBatcher.InvalidBeneficiary.selector);
        depositBatcher.join(address(0), externalEuint64.wrap(bytes32(0)), "");
    }

    function test_join_emptyProofTakesOnlyAHandleTheCallerMayUse() public {
        _shieldUsdc(alice.addr, 100e6);
        bytes32 aliceBalance = euint64.unwrap(cUsdc.confidentialBalanceOf(alice.addr));

        vm.expectRevert(abi.encodeWithSelector(FHE.SenderNotAllowedToUseHandle.selector, aliceBalance, bob.addr));
        vm.prank(bob.addr);
        depositBatcher.join(bob.addr, externalEuint64.wrap(aliceBalance), "");
    }

    function test_join_returnsAnAmountTheCallerMayUse() public {
        uint256 batchId = depositBatcher.currentBatchId();
        HandleJoiner joiner = new HandleJoiner();
        _shieldUsdc(alice.addr, 100e6);
        _nextBlock();
        vm.startPrank(alice.addr);
        cUsdc.confidentialTransfer(address(joiner), cUsdc.confidentialBalanceOf(alice.addr));
        vm.stopPrank();

        _nextBlock();
        assertTrue(joiner.joinWithWholeBalance(depositBatcher, bob.addr), "join's result is not allowed to its caller");
        assertEq(_depositOf(bob, depositBatcher, batchId), 100e6);
    }

    // ---------------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------------

    /// @dev The mock InputVerifier's error for a proof signed for another user or contract
    bytes4 internal constant INVALID_SIGNER = bytes4(keccak256("InvalidSigner(address)"));

    /// @dev A deposit group of {GROUP_SIZE} as the SDK sends it: `amount` to the deposit batcher, a zero to each decoy
    function _group(uint64 amount) internal view returns (address[] memory batchers, uint64[] memory amounts) {
        batchers = new address[](GROUP_SIZE);
        amounts = new uint64[](GROUP_SIZE);
        batchers[0] = address(depositBatcher);
        amounts[0] = amount;
        for (uint256 i; i < decoys.length; i++) {
            batchers[i + 1] = address(decoys[i]);
        }
    }

    /// @dev `user`'s cUSDC allocation of `amounts` to `batchers`, every leg encrypted by `user` for the router in one
    ///      input proof
    function _allocate(Account memory user, address[] memory batchers, uint64[] memory amounts)
        internal
        returns (IVaultBatcherConfidentialRouter.Allocation[] memory legs, bytes memory inputProof)
    {
        uint256[] memory values = new uint256[](amounts.length);
        FheType[] memory types = new FheType[](amounts.length);
        for (uint256 i; i < amounts.length; i++) {
            values[i] = amounts[i];
            types[i] = FheType.Uint64;
        }
        bytes32[] memory handles;
        (handles, inputProof) = encrypt(values, types, user.addr, address(router));

        legs = new IVaultBatcherConfidentialRouter.Allocation[](batchers.length);
        for (uint256 i; i < batchers.length; i++) {
            legs[i] = IVaultBatcherConfidentialRouter.Allocation({
                batcher: batchers[i], token: address(cUsdc), amount: externalEuint64.wrap(handles[i])
            });
        }
    }

    /// @dev The SDK's deposit to a vault group: `user` sends an encrypted `total` of cUSDC to the router and calls it
    ///      back with the legs
    function _pushToRouter(
        Account memory user,
        uint64 total,
        IVaultBatcherConfidentialRouter.Allocation[] memory legs,
        bytes memory legsProof
    ) internal {
        _nextBlock();
        (externalEuint64 encrypted, bytes memory inputProof) = encryptUint64(total, user.addr, address(cUsdc));
        vm.prank(user.addr);
        cUsdc.confidentialTransferAndCall(address(router), encrypted, inputProof, abi.encode(legs, legsProof));
    }

    /// @dev `user`'s deposit in `batcher`'s batch `batchId`, decrypted as the user would
    function _depositOf(Account memory user, VaultBatcher batcher, uint256 batchId) internal returns (uint256) {
        euint64 deposit = batcher.deposits(batchId, user.addr);
        assertTrue(_isInitialized(deposit), "no deposit recorded");
        return _userDecrypt(user, euint64.unwrap(deposit), address(batcher));
    }

    /// @dev Whether `logs` hold `batcher`'s Joined event for `account` in batch `batchId`
    function _joined(Vm.Log[] memory logs, address batcher, uint256 batchId, address account)
        internal
        pure
        returns (bool)
    {
        for (uint256 i; i < logs.length; i++) {
            if (
                logs[i].emitter == batcher && logs[i].topics[0] == BatcherConfidential.Joined.selector
                    && uint256(logs[i].topics[1]) == batchId && address(uint160(uint256(logs[i].topics[2]))) == account
            ) return true;
        }
        return false;
    }

    function _pair(address a, address b) internal pure returns (address[] memory pair) {
        pair = new address[](2);
        (pair[0], pair[1]) = (a, b);
    }

    function _amounts(uint64 a, uint64 b) internal pure returns (uint64[] memory amounts) {
        amounts = new uint64[](2);
        (amounts[0], amounts[1]) = (a, b);
    }
}
