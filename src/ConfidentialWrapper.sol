// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";

/// @notice Confidential (ERC-7984) wrapper of a public ERC-20, the cAsset / cShare of Zama's Confidential Vaults:
///         cUSDC over the pool's USDC, and cShare over the Centrifuge share token.
///
///         `wrap` (shield) is public: it pulls the ERC-20 and mints an encrypted balance of the same value.
///         `unwrap` burns an encrypted amount and marks it publicly decryptable; `finalizeUnwrap` releases the
///         ERC-20 once the KMS returns the cleartext and its proof. Balances use at most 6 decimals, so USDC wraps
///         1:1 and an 18-decimal share token wraps at `rate() == 1e12`.
contract ConfidentialWrapper is ZamaEthereumConfig, ERC7984ERC20Wrapper {
    constructor(IERC20 underlying_, string memory name_, string memory symbol_, string memory contractURI_)
        ERC7984(name_, symbol_, contractURI_)
        ERC7984ERC20Wrapper(underlying_)
    {}
}
