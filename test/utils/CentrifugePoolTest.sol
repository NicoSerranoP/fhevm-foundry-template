// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FhevmTest} from "forge-fhevm/FhevmTest.sol";
import {euint64, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

import {CentrifugeIntegrationTest} from "centrifuge-protocol/test/integration/Integration.t.sol";
import {BatchRequestManagerCallLib} from "centrifuge-protocol/test/vaults/utils/BatchRequestManagerCallLib.sol";
import {MockUSDC} from "./MockUSDC.sol";
import {D18, d18} from "centrifuge-protocol/src/misc/types/D18.sol";
import {CastLib} from "centrifuge-protocol/src/misc/libraries/CastLib.sol";
import {PoolId} from "centrifuge-protocol/src/core/types/PoolId.sol";
import {AssetId} from "centrifuge-protocol/src/core/types/AssetId.sol";
import {AccountId} from "centrifuge-protocol/src/core/types/AccountId.sol";
import {RequestId} from "centrifuge-protocol/src/core/types/RequestId.sol";
import {ShareClassId} from "centrifuge-protocol/src/core/types/ShareClassId.sol";
import {IValuation} from "centrifuge-protocol/src/core/hub/interfaces/IValuation.sol";
import {IHubRequestManager} from "centrifuge-protocol/src/core/hub/interfaces/IHubRequestManager.sol";
import {ISpokeRegistry} from "centrifuge-protocol/src/core/spoke/interfaces/ISpokeRegistry.sol";
import {VaultUpdateKind, ManagerKind} from "centrifuge-protocol/src/core/messaging/libraries/MessageLib.sol";
import {IShareTokenRegistrar} from "centrifuge-protocol/src/token/interfaces/IShareTokenRegistrar.sol";
import {USD_ID} from "centrifuge-protocol/src/deployment/Currencies.sol";
import {IAsyncVault} from "centrifuge-protocol/src/vaults/interfaces/IAsyncVault.sol";
import {IShareToken} from "centrifuge-protocol/src/token/interfaces/IShareToken.sol";

import {Vm} from "forge-std/Vm.sol";

import {ConfidentialWrapper} from "../../src/ConfidentialWrapper.sol";
import {ConfidentialShareWrapper} from "../../src/ConfidentialShareWrapper.sol";

/// @notice A full Centrifuge protocol (hub and spoke on one chain) with one pool built the way the fork's
///         script/sepolia/PoolSetup.s.sol builds it on Sepolia, the FHEVM mocks, and the pool manager's
///         steps from script/sepolia/ManagerActions.s.sol.
abstract contract CentrifugePoolTest is FhevmTest, CentrifugeIntegrationTest {
    using CastLib for *;

    uint128 internal constant GAS = 4_000_000;
    AccountId internal constant ASSET_ACCOUNT = AccountId.wrap(0x01);
    AccountId internal constant EQUITY_ACCOUNT = AccountId.wrap(0x02);
    AccountId internal constant LOSS_ACCOUNT = AccountId.wrap(0x03);
    AccountId internal constant GAIN_ACCOUNT = AccountId.wrap(0x04);

    address internal manager = makeAddr("poolManager");

    PoolId internal poolId;
    ShareClassId internal scId;
    AssetId internal assetId;
    MockUSDC internal usdc;
    IAsyncVault internal vault;
    address internal shareToken;

    ConfidentialWrapper internal cUsdc;
    ConfidentialWrapper internal cShare;

    function setUp() public virtual override(FhevmTest, CentrifugeIntegrationTest) {
        // FhevmTest first: it pins the chain id the FHEVM mocks sign for
        FhevmTest.setUp();
        CentrifugeIntegrationTest.setUp();

        usdc = new MockUSDC();
        _createPool();

        cUsdc = new ConfidentialWrapper(IERC20(address(usdc)), "Confidential USDC", "cUSDC", "");
        cShare = new ConfidentialShareWrapper(IShareToken(shareToken), "Confidential Test Share", "cTSHARE", "");
    }

    // ---------------------------------------------------------------------------------------------
    // Pool: PoolSetup.createPool(), with `manager` as the pool manager
    // ---------------------------------------------------------------------------------------------

    function _createPool() internal {
        poolId = hubRegistry.poolId(LOCAL_CENTRIFUGE_ID, 1);
        scId = shareClassManager.previewNextShareClassId(poolId);
        bytes32 registrar = address(shareTokenRegistrar).toBytes32();

        vm.prank(address(opsGuardian.opsSafe()));
        opsGuardian.createPool(poolId, manager, USD_ID);

        vm.deal(manager, 100 ether);
        vm.startPrank(manager);

        hub.setPoolMetadata(poolId, bytes("Test pool"));
        hub.addShareClass(poolId, "Test Share", "TSHARE", bytes32(bytes8(poolId.raw())));
        hub.createAccount(poolId, ASSET_ACCOUNT, true);
        hub.createAccount(poolId, EQUITY_ACCOUNT, false);
        hub.createAccount(poolId, GAIN_ACCOUNT, false);
        hub.createAccount(poolId, LOSS_ACCOUNT, true);

        subsidyManager.deposit{value: 1 ether}(poolId);

        assetId = spoke.registerAsset{value: GAS}(LOCAL_CENTRIFUGE_ID, address(usdc), 0, manager);

        hub.notifyPool{value: GAS}(poolId, LOCAL_CENTRIFUGE_ID, manager);
        hub.notifyShareClass{value: GAS}(poolId, scId, LOCAL_CENTRIFUGE_ID, registrar, "", 0, manager);
        hub.managerCall(
            poolId,
            LOCAL_CENTRIFUGE_ID,
            registrar,
            abi.encode(uint8(IShareTokenRegistrar.RegistrarCall.SetHook), scId, address(freezeOnlyHook)),
            0,
            0,
            manager
        );

        AccountId[4] memory accounts = [ASSET_ACCOUNT, EQUITY_ACCOUNT, GAIN_ACCOUNT, LOSS_ACCOUNT];
        hub.initializeHolding(poolId, scId, assetId, IValuation(address(identityValuation)), accounts);
        hub.setRequestManager{value: GAS}(
            poolId,
            LOCAL_CENTRIFUGE_ID,
            IHubRequestManager(address(batchRequestManager)),
            address(asyncRequestManager).toBytes32(),
            manager
        );
        hub.updateManager{value: GAS}(
            poolId, LOCAL_CENTRIFUGE_ID, ManagerKind.Spoke, address(asyncRequestManager).toBytes32(), true, manager
        );
        hub.updateManager{value: GAS}(
            poolId, LOCAL_CENTRIFUGE_ID, ManagerKind.Adapter, address(batchRequestManager).toBytes32(), true, manager
        );

        hub.updateSharePrice(poolId, scId, d18(1e18), uint64(block.timestamp));
        hub.notifySharePrice{value: GAS}(poolId, scId, LOCAL_CENTRIFUGE_ID, manager);
        hub.notifyAssetPrice{value: GAS}(poolId, scId, assetId, manager);

        // Draining the recorded logs here is safe: forge-fhevm reads them back for FHE events, and none ran yet
        vm.recordLogs();
        hub.updateVault{value: GAS}(
            poolId, scId, assetId, address(asyncVaultFactory).toBytes32(), VaultUpdateKind.DeployAndLink, "", 0, manager
        );
        vault = IAsyncVault(_linkedVault());
        hub.managerCall(
            poolId,
            LOCAL_CENTRIFUGE_ID,
            registrar,
            abi.encode(uint8(IShareTokenRegistrar.RegistrarCall.SetVault), scId, assetId.raw(), address(vault)),
            0,
            0,
            manager
        );

        vm.stopPrank();

        shareToken = address(spokeRegistry.shareToken(poolId, scId));
    }

    function _linkedVault() internal view returns (address linked) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] == ISpokeRegistry.LinkVault.selector) {
                (, linked) = abi.decode(logs[i].data, (uint256, address));
            }
        }
        require(linked != address(0), "vault not linked");
    }

    // ---------------------------------------------------------------------------------------------
    // Pool manager: ManagerActions
    // ---------------------------------------------------------------------------------------------

    function _approveDeposits(uint128 assets) internal {
        uint32 epoch = batchRequestManager.nowDepositEpoch(poolId, scId, assetId);
        D18 price = hub.pricePoolPerAsset(poolId, scId, assetId);
        _managerCall(BatchRequestManagerCallLib.approveDeposits(scId, assetId, epoch, assets, price, manager), GAS);
    }

    function _issueShares() internal {
        uint32 epoch = batchRequestManager.nowIssueEpoch(poolId, scId, assetId);
        (D18 price,) = shareClassManager.pricePoolPerShare(poolId, scId);
        _managerCall(BatchRequestManagerCallLib.issueShares(scId, assetId, epoch, price, 0, manager), GAS);
    }

    function _notifyDeposit(address investor) internal {
        vm.prank(manager);
        batchRequestManager.notifyDeposit{value: GAS}(
            poolId,
            scId,
            assetId,
            RequestId.wrap(uint256(investor.toBytes32())),
            batchRequestManager.maxDepositClaims(poolId, scId, investor.toBytes32(), assetId),
            manager
        );
    }

    function _approveRedeems(uint128 shares) internal {
        uint32 epoch = batchRequestManager.nowRedeemEpoch(poolId, scId, assetId);
        D18 price = hub.pricePoolPerAsset(poolId, scId, assetId);
        _managerCall(BatchRequestManagerCallLib.approveRedeems(scId, assetId, epoch, shares, price), 0);
    }

    function _revokeShares() internal {
        uint32 epoch = batchRequestManager.nowRevokeEpoch(poolId, scId, assetId);
        (D18 price,) = shareClassManager.pricePoolPerShare(poolId, scId);
        _managerCall(BatchRequestManagerCallLib.revokeShares(scId, assetId, epoch, price, 0, manager), GAS);
    }

    function _notifyRedeem(address investor) internal {
        vm.prank(manager);
        batchRequestManager.notifyRedeem{value: GAS}(
            poolId,
            scId,
            assetId,
            RequestId.wrap(uint256(investor.toBytes32())),
            batchRequestManager.maxRedeemClaims(poolId, scId, investor.toBytes32(), assetId),
            manager
        );
    }

    /// @dev The pool's NAV moved: the share price is now `price` pool units (USD, 18 decimals) per share
    function _setSharePrice(uint128 price) internal {
        vm.startPrank(manager);
        hub.updateSharePrice(poolId, scId, d18(price), uint64(block.timestamp));
        hub.notifySharePrice{value: GAS}(poolId, scId, LOCAL_CENTRIFUGE_ID, manager);
        vm.stopPrank();
    }

    function _managerCall(bytes memory payload, uint256 value) internal {
        vm.prank(manager);
        hub.managerCall{value: value}(
            poolId, LOCAL_CENTRIFUGE_ID, address(batchRequestManager).toBytes32(), payload, 0, value, manager
        );
    }

    // ---------------------------------------------------------------------------------------------
    // Confidential tokens
    // ---------------------------------------------------------------------------------------------

    /// @dev Moves to the next block. The FHEVM host caps the HCU that all transactions of a block spend together,
    ///      not only each one's, so a test that runs a whole flow in one block trips a cap no chain would: every
    ///      user action here gets a block of its own, as it would on chain.
    function _nextBlock() internal {
        vm.roll(block.number + 1);
    }

    /// @dev Mints `amount` USDC to `user` and shields it into cUSDC (public, like any wrap)
    function _shieldUsdc(address user, uint64 amount) internal {
        _nextBlock();
        usdc.mint(user, amount);
        vm.startPrank(user);
        usdc.approve(address(cUsdc), amount);
        cUsdc.wrap(user, amount);
        vm.stopPrank();
    }

    /// @dev `user` sends an encrypted `amount` of `token` to `to` and calls it back: how a user joins a batcher
    function _sendAndCall(Account memory user, ConfidentialWrapper token, address to, uint64 amount) internal {
        _nextBlock();
        (externalEuint64 encrypted, bytes memory inputProof) = encryptUint64(amount, user.addr, address(token));
        vm.prank(user.addr);
        token.confidentialTransferAndCall(to, encrypted, inputProof, "");
    }

    /// @dev Decrypts `user`'s balance of `token`, as the user would through the relayer
    function _balanceOf(Account memory user, IERC7984ERC20Wrapper token) internal returns (uint256) {
        euint64 balance = token.confidentialBalanceOf(user.addr);
        if (!_isInitialized(balance)) return 0;
        return _userDecrypt(user, euint64.unwrap(balance), address(token));
    }

    function _userDecrypt(Account memory user, bytes32 handle, address contractAddress) internal returns (uint256) {
        return userDecrypt(handle, user.addr, contractAddress, signUserDecrypt(user.key, contractAddress));
    }

    /// @dev The KMS's answer for one publicly decryptable euint64: its cleartext and the proof the chain checks.
    ///      `publicDecrypt` checks the handle is publicly decryptable, but signs `abi.encode(uint256[])`; the
    ///      KMS signs (and `FHE.checkSignatures` verifies) the cleartexts as values, here `abi.encode(uint64)`.
    function _publicDecrypt(bytes32 handle) internal returns (uint64 cleartext, bytes memory proof) {
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = handle;
        (uint256[] memory cleartexts,) = publicDecrypt(handles);
        cleartext = uint64(cleartexts[0]);
        proof = buildDecryptionProof(handle, abi.encode(cleartext));
    }

    function _isInitialized(euint64 value) internal pure returns (bool) {
        return euint64.unwrap(value) != bytes32(0);
    }
}
