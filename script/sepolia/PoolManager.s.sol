// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {D18, d18} from "centrifuge-protocol/src/misc/types/D18.sol";
import {CastLib} from "centrifuge-protocol/src/misc/libraries/CastLib.sol";
import {RequestId} from "centrifuge-protocol/src/core/types/RequestId.sol";
import {BatchRequestManagerCallLib} from "centrifuge-protocol/test/vaults/utils/BatchRequestManagerCallLib.sol";

import {CentrifugeContext} from "./CentrifugeContext.sol";

/// @notice What the pool manager does between a batcher's request and its settlement, one step per call, signed
///         by a manager of the pool. The fork's script/sepolia/ManagerActions.s.sol, run from this project; the
///         investor is a batcher (see ConfidentialVault.s.sol status, or deployments/).
///
///         deposit: approveDeposits(assets) -> issueShares() -> notifyDeposit(depositBatcher)
///         redeem:  approveRedeems(shares)  -> revokeShares() -> notifyRedeem(redeemBatcher)
///
///         updateSharePrice(price) moves the share price (18 decimals) the next issuance or revocation uses: how
///         the pool's yield reaches the redeem batcher. `notify*` is open to anyone.
///
///         updateHubManager(who, canManage) adds or removes a manager of the pool, such as the website's keeper key
///         (VITE_KEEPER_PRIVATE_KEY), which then runs the steps above from the browser or `npm run keeper`.
contract PoolManager is CentrifugeContext {
    using CastLib for *;

    function approveDeposits(uint128 assets) external {
        _load();
        uint32 epoch = requestManager.nowDepositEpoch(poolId, scId, assetId);
        D18 price = hub.pricePoolPerAsset(poolId, scId, assetId);

        _call(BatchRequestManagerCallLib.approveDeposits(scId, assetId, epoch, assets, price, msg.sender), GAS);
    }

    function issueShares() external {
        _load();
        uint32 epoch = requestManager.nowIssueEpoch(poolId, scId, assetId);
        (D18 price,) = shareClassManager.pricePoolPerShare(poolId, scId);

        _call(BatchRequestManagerCallLib.issueShares(scId, assetId, epoch, price, 0, msg.sender), GAS);
    }

    function notifyDeposit(address investor) external {
        _load();
        vm.startBroadcast();
        requestManager.notifyDeposit{value: GAS}(
            poolId,
            scId,
            assetId,
            RequestId.wrap(uint256(investor.toBytes32())),
            requestManager.maxDepositClaims(poolId, scId, investor.toBytes32(), assetId),
            msg.sender
        );
        vm.stopBroadcast();
    }

    function approveRedeems(uint128 shares) external {
        _load();
        uint32 epoch = requestManager.nowRedeemEpoch(poolId, scId, assetId);
        D18 price = hub.pricePoolPerAsset(poolId, scId, assetId);

        _call(BatchRequestManagerCallLib.approveRedeems(scId, assetId, epoch, shares, price), 0);
    }

    function revokeShares() external {
        _load();
        uint32 epoch = requestManager.nowRevokeEpoch(poolId, scId, assetId);
        (D18 price,) = shareClassManager.pricePoolPerShare(poolId, scId);

        _call(BatchRequestManagerCallLib.revokeShares(scId, assetId, epoch, price, 0, msg.sender), GAS);
    }

    function notifyRedeem(address investor) external {
        _load();
        vm.startBroadcast();
        requestManager.notifyRedeem{value: GAS}(
            poolId,
            scId,
            assetId,
            RequestId.wrap(uint256(investor.toBytes32())),
            requestManager.maxRedeemClaims(poolId, scId, investor.toBytes32(), assetId),
            msg.sender
        );
        vm.stopBroadcast();
    }

    function updateHubManager(address who, bool canManage) external {
        _load();
        vm.startBroadcast();
        hub.updateHubManager(poolId, who, canManage);
        vm.stopBroadcast();
    }

    function updateSharePrice(uint128 price) external {
        _load();
        vm.startBroadcast();
        hub.updateSharePrice(poolId, scId, d18(price), uint64(block.timestamp));
        hub.notifySharePrice{value: GAS}(poolId, scId, centrifugeId, msg.sender);
        vm.stopBroadcast();
    }

    function _call(bytes memory payload, uint256 value) internal {
        vm.startBroadcast();
        hub.managerCall{value: value}(
            poolId, centrifugeId, address(requestManager).toBytes32(), payload, 0, value, msg.sender
        );
        vm.stopBroadcast();
    }
}
