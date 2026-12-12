// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

/// @title IVaultBatcherConfidential
/// @custom:security-contact security@zama.ai
/// @notice Gateway-specific batcher extension: pull join, third-party recover, vault wiring, and
/// timing/slippage. Claim, quit, dispatch, and callback remain on OpenZeppelin `BatcherConfidential`.
interface IVaultBatcherConfidential {
    error BatchTooYoung(uint256 batchId, uint256 elapsed, uint256 required);
    error InvalidTokenRate();
    error RouteAssetMismatch(address actualAsset, address expectedAsset);
    error RouteShareMismatch(address actualShare, address expectedShare);
    error SlippageExceeded(uint256 batchId, uint256 actual, uint256 minimum);
    error InvalidMaxSlippageBps();
    error InvalidMinBatchAge();
    error InvalidCallbackDeadline();
    error InvalidBeneficiary();

    event MinBatchAgeSet(uint256 minBatchAge);
    event CallbackDeadlineSet(uint256 callbackDeadline);
    event MaxSlippageBpsSet(uint16 maxSlippageBps);

    /// @notice Confidential input token pulled on join.
    function fromToken() external view returns (IERC7984ERC20Wrapper);

    /// @notice Confidential output token paid on claim.
    function toToken() external view returns (IERC7984ERC20Wrapper);

    /// @notice Pull encrypted amount from caller; credit `beneficiary` in the current batch.
    function join(address beneficiary, externalEuint64 encryptedAmount, bytes calldata inputProof)
        external
        returns (euint64 joined);

    /// @notice Refund `account`'s deposit in a canceled batch, on their behalf.
    function recover(uint256 batchId, address account) external returns (euint64 refunded);

    function vault() external view returns (IERC4626);
    function minBatchAge() external view returns (uint256);
    function callbackDeadline() external view returns (uint256);
    function batchCreatedAt(uint256 batchId) external view returns (uint256);
    function batchDispatchedAt(uint256 batchId) external view returns (uint256);
    function batchMaxSlippageBps(uint256 batchId) external view returns (uint16);
    function maxSlippageBps() external view returns (uint16);
    function batchMinBatchAge(uint256 batchId) external view returns (uint256);
    function batchCallbackDeadline(uint256 batchId) external view returns (uint256);
}
