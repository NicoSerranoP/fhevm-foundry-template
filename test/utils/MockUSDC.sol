// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Local stand-in for the pool's asset on Sepolia, Zama's mock USDC (`USDC_MOCK` in Zama's protocol registry,
///         0x9b5Cd13b8eFbB58Dc25A05CF411D8056058aDFfF): 6 decimals, and anyone can `mint` to anyone. The Sepolia
///         token caps a mint at 1,000,000 USDC (1e12); the tests never come near it.
contract MockUSDC is ERC20 {
    constructor() ERC20("USDCMock", "USDCMock") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
