// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Hub} from "centrifuge-protocol/src/core/hub/Hub.sol";
import {PoolId} from "centrifuge-protocol/src/core/types/PoolId.sol";
import {AssetId} from "centrifuge-protocol/src/core/types/AssetId.sol";
import {ShareClassId} from "centrifuge-protocol/src/core/types/ShareClassId.sol";
import {ShareClassManager} from "centrifuge-protocol/src/core/hub/ShareClassManager.sol";
import {BatchRequestManager} from "centrifuge-protocol/src/vaults/BatchRequestManager.sol";
import {IAsyncVault} from "centrifuge-protocol/src/vaults/interfaces/IAsyncVault.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

import {Script} from "forge-std/Script.sol";

/// @notice The Centrifuge pool every script/sepolia script works on, read back from the records the fork's own
///         scripts wrote when they deployed it (dependencies/centrifuge-protocol-*/deployments), and the
///         confidential vault this project deployed over it (deployments/). DEPLOYMENT_ID names the deployment.
abstract contract CentrifugeContext is Script {
    /// @dev Where the fork recorded its Sepolia deployments, as installed by soldeer
    string internal constant CENTRIFUGE_DEPLOYMENTS = "dependencies/centrifuge-protocol-main/deployments";

    /// @dev Zama's cUSDC on Sepolia (`CONFIDENTIAL_USDC_MOCK` in Zama's protocol registry, github.com/zama-ai/
    ///      protocol-registry, testnet.json): the ERC-7984 wrapper of the pool's USDC, an upgradeable proxy owned by
    ///      Zama's protocol DAO. It is listed in Zama's token wrapper registry, which the multi-vault router
    ///      requires, and Zama's own USDC vault batchers take it, so a batcher over it can share a router call with
    ///      theirs.
    IERC7984ERC20Wrapper internal constant CUSDC = IERC7984ERC20Wrapper(0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639);

    uint128 internal constant GAS = 4_000_000;

    string internal id;
    uint16 internal centrifugeId;
    PoolId internal poolId;
    ShareClassId internal scId;
    AssetId internal assetId;
    IAsyncVault internal vault;
    address internal usdc;
    address internal shareToken;

    Hub internal hub;
    BatchRequestManager internal requestManager;
    ShareClassManager internal shareClassManager;

    function _load() internal {
        id = vm.envOr("DEPLOYMENT_ID", string("nico2"));

        // Reads only the deployment records, which fs_permissions makes readable
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory protocol = vm.readFile(_centrifugePath("protocol.json"));
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory pool = vm.readFile(_centrifugePath("pool.json"));

        centrifugeId = uint16(vm.parseJsonUint(protocol, ".centrifugeId"));
        poolId = PoolId.wrap(uint64(vm.parseJsonUint(pool, ".poolId")));
        scId = ShareClassId.wrap(bytes16(vm.parseJsonBytes(pool, ".shareClassId")));
        assetId = AssetId.wrap(uint128(vm.parseJsonUint(pool, ".assetId")));
        vault = IAsyncVault(vm.parseJsonAddress(pool, ".vault"));
        usdc = vm.parseJsonAddress(pool, ".usdc");
        shareToken = vm.parseJsonAddress(pool, ".shareToken");

        hub = Hub(_protocolAddress(protocol, "hub"));
        requestManager = BatchRequestManager(_protocolAddress(protocol, "batchRequestManager"));
        shareClassManager = ShareClassManager(_protocolAddress(protocol, "shareClassManager"));
    }

    /// @dev This project's record of the confidential vault deployed over the pool
    function _vaultRecordPath() internal view returns (string memory) {
        return string.concat("deployments/sepolia-", id, "/confidential-vault.json");
    }

    function _vaultRecordAddress(string memory key) internal view returns (address) {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        return vm.parseJsonAddress(vm.readFile(_vaultRecordPath()), string.concat(".", key));
    }

    function _centrifugePath(string memory file) private view returns (string memory) {
        return string.concat(CENTRIFUGE_DEPLOYMENTS, "/sepolia-", id, "/", file);
    }

    function _protocolAddress(string memory protocol, string memory name) private pure returns (address) {
        return vm.parseJsonAddress(protocol, string.concat(".contracts.", name, ".address"));
    }
}
