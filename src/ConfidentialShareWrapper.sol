// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {IShareToken} from "centrifuge-protocol/src/token/interfaces/IShareToken.sol";

import {ConfidentialWrapper} from "./ConfidentialWrapper.sol";

/// @notice The cShare: the confidential wrapper of a Centrifuge share token, which applies the share token's transfer
///         rules to its own balances. The share token's hook (FreezeOnly, FullRestrictions) checks every account a
///         share moves between; a plain wrapper would let an account the pool froze, or one that is no member, move
///         its exposure in cShare, and hand it to an account that unwraps or redeems it.
///
///         Every cShare movement is checked as a share transfer: a transfer between its two accounts, a wrap as one
///         from this wrapper to the account credited, an unwrap as one from the account debited to this wrapper.
///         Amounts stay encrypted, so the check runs with a value of 0: the hooks restrict accounts, not amounts.
contract ConfidentialShareWrapper is ConfidentialWrapper {
    /// @dev The share token's transfer rules forbid moving shares from `from` to `to`
    error TransferRestricted(address from, address to);

    constructor(IShareToken share, string memory name_, string memory symbol_, string memory contractUri_)
        ConfidentialWrapper(IERC20(address(share)), name_, symbol_, contractUri_)
    {}

    function _update(address from, address to, euint64 amount) internal override returns (euint64) {
        address source = from == address(0) ? address(this) : from;
        address target = to == address(0) ? address(this) : to;
        require(
            IShareToken(address(underlying())).checkTransferRestriction(source, target, 0), TransferRestricted(from, to)
        );
        return super._update(from, to, amount);
    }
}
