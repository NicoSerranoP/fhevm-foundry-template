// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

import {ITokenWrapperRegistry} from "./ITokenWrapperRegistry.sol";

/// @title IVaultBatcherConfidentialRouter
/// @custom:security-contact security@zama.ai
/// @notice Multi-batcher fan-out router API. Push entrypoint is `IERC7984Receiver.onConfidentialTransferReceived`.
interface IVaultBatcherConfidentialRouter {
    /// @param batcher Target batcher for this leg.
    /// @param token Token spent on the pull path; ignored on push (token is `msg.sender`).
    /// @param amount Encrypted amount for this leg, encrypted by the account the entrypoint verifies it
    /// against: the caller on pull, the token's reported `operator` on push.
    struct Allocation {
        address batcher;
        address token;
        externalEuint64 amount;
    }

    error UnlistedConfidentialToken(address token);

    /// @notice Thrown when a leg carries no input proof — the only form attributable to its encryptor.
    error MissingInputProof();

    error InvalidTokenWrapperRegistry();

    function tokenWrapperRegistry() external view returns (ITokenWrapperRegistry);

    /// @notice Pull each leg's token from the caller and join into the named batcher.
    /// @dev Requires an ERC7984 operator grant to this router on every leg's token.
    function join(Allocation[] calldata legs, bytes calldata inputProof) external;
}
