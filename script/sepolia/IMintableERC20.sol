// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";

/// @notice The pool's asset on Sepolia, Zama's mock USDC (`USDC_MOCK` in Zama's protocol registry,
///         0x9b5Cd13b8eFbB58Dc25A05CF411D8056058aDFfF): 6 decimals, and anyone can `mint` to anyone, at most
///         1,000,000 USDC (1e12) a call. Zama's cUSDC wraps it.
interface IMintableERC20 is IERC20Metadata {
    function mint(address to, uint256 amount) external;
}
