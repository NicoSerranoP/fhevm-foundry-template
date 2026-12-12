// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

/// @title ITokenWrapperRegistry
/// @custom:security-contact security@zama.ai
/// @notice The one membership query the router needs from the Zama protocol wrappers registry.
/// @dev Declared here because no ABI ships with `lib/protocol-registry` — it carries addresses only
/// (mainnet `0xeb5015fF021DB115aCe010f23F55C2591059bBA0`, Sepolia
/// `0x2f0750Bbb0A246059d80e94c454586a7F27a128e`). The deployed registry is an upgradeable proxy under
/// protocol governance, so a consumer inherits both its listing and its upgrade authority.
interface ITokenWrapperRegistry {
    /// @notice Whether `token` is a governance-listed, non-revoked ERC-7984 wrapper.
    /// @dev Answers membership only; it implies nothing about what the wrapper wraps.
    function isConfidentialTokenValid(address token) external view returns (bool);
}
