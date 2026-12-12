// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {FheType} from "@fhevm/solidity/lib/FheType.sol";
import {IFHEVMExecutor, Impl} from "@fhevm/solidity/lib/Impl.sol";

import {ITokenWrapperRegistry} from "./interfaces/ITokenWrapperRegistry.sol";
import {IVaultBatcherConfidential} from "./interfaces/IVaultBatcherConfidential.sol";
import {IVaultBatcherConfidentialRouter} from "./interfaces/IVaultBatcherConfidentialRouter.sol";

/// @title VaultBatcherConfidentialRouter
/// @custom:security-contact security@zama.ai
/// @notice Multi-batcher fan-out (pull or push) with encrypted amounts; ownerless, no target allowlist.
/// @dev Pull needs a per-leg operator grant; push accepts only registry-listed wrappers; only
/// all-or-nothing wrappers are router-compatible (see `_sweep`). Remainder swept each leg. Every leg amount reaches the fan-out through `_verifyAllocation`, so the only
/// handles this router grants rights over are ones it verified against a named account — never a
/// value handed back by a leg's token or batcher, both of which are arbitrary caller-named contracts.
contract VaultBatcherConfidentialRouter is
    IVaultBatcherConfidentialRouter,
    IERC7984Receiver,
    ZamaEthereumConfig,
    ReentrancyGuardTransient
{
    /// @inheritdoc IVaultBatcherConfidentialRouter
    ITokenWrapperRegistry public immutable tokenWrapperRegistry;

    /// @notice Zero registry would leave the push hook permanently reverting.
    constructor(ITokenWrapperRegistry tokenWrapperRegistry_) {
        require(address(tokenWrapperRegistry_) != address(0), InvalidTokenWrapperRegistry());
        tokenWrapperRegistry = tokenWrapperRegistry_;
    }

    /// @inheritdoc IERC7984Receiver
    /// @notice Push fan-out: split `msg.sender`'s pushed amount across `data` legs; sweep remainder to `from`.
    /// @dev `data = abi.encode(Allocation[] legs, bytes inputProof)`. Leg amounts and `inputProof` must
    /// be encrypted by `operator` (the account that called `confidentialTransferAndCall`), not by the
    /// wrapper or a relayer. Over-allocated legs take zero; round splits down. Registry gate: `operator`
    /// is only as trustworthy as `msg.sender`.
    /// @param operator ERC-7984's name for the account that called the token — the payer on a plain
    /// transfer, an approved spender on `confidentialTransferFromAndCall`, and unrelated to the
    /// per-leg `setOperator` grant `_joinThroughBatcher` opens. Every leg amount must be encrypted
    /// as theirs.
    /// @param from Beneficiary credited in each batcher and paid any remainder.
    /// @param data Encoded leg allocations and shared input proof, both authored by `operator`.
    /// @return Encrypted success; remainder is returned via sweep, not the callback return value.
    function onConfidentialTransferReceived(address operator, address from, euint64, bytes calldata data)
        external
        nonReentrant
        returns (ebool)
    {
        require(tokenWrapperRegistry.isConfidentialTokenValid(msg.sender), UnlistedConfidentialToken(msg.sender));

        (Allocation[] memory legs, bytes memory inputProof) = abi.decode(data, (Allocation[], bytes));

        IERC7984ERC20Wrapper asset = IERC7984ERC20Wrapper(msg.sender);
        for (uint256 i = 0; i < legs.length; ++i) {
            _joinThroughBatcher(legs[i].batcher, asset, from, _verifyAllocation(operator, legs[i].amount, inputProof));
        }
        _sweep(asset, from);

        // Keep custody of the inbound transfer; remainder already swept.
        ebool success = FHE.asEbool(true);
        FHE.allowTransient(success, msg.sender);
        return success;
    }

    /// @inheritdoc IVaultBatcherConfidentialRouter
    /// @dev Multi-token pull path; requires an ERC-7984 operator grant on each leg's token.
    /// Each leg pulls, joins, and sweeps before the next; HCU cost scales with leg count (~20M tx ceiling).
    /// Legs are verified as the caller's own allocation, the same binding the push path applies to its
    /// reported `operator`. The amount forwarded to the batcher is that verified handle rather than the
    /// token's reported transfer: an ERC-7984 transfer is all-or-nothing, so the two agree whenever the
    /// pull succeeded, and when it did not the batcher's own pull finds an empty router and credits
    /// nothing — the same outcome, without the router vouching for a handle a caller-named token chose.
    function join(Allocation[] calldata legs, bytes calldata inputProof) external nonReentrant {
        for (uint256 i = 0; i < legs.length; ++i) {
            IERC7984ERC20Wrapper token = IERC7984ERC20Wrapper(legs[i].token);

            euint64 amount = _verifyAllocation(msg.sender, legs[i].amount, inputProof);
            FHE.allowTransient(amount, address(token));
            token.confidentialTransferFrom(msg.sender, address(this), amount);

            _joinThroughBatcher(legs[i].batcher, token, msg.sender, amount);
            _sweep(token, msg.sender);
        }
    }

    /// @dev The one way a leg amount enters the fan-out: `amount` is accepted only as `operator`'s
    /// encrypted input — the caller on the pull path, the token's reported `operator` on the push path.
    /// Input proofs carry no nonce or expiry, so a proof authorizes whoever can present the
    /// `(userAddress, contractAddress)` pair it names; naming the account explicitly is what keeps a
    /// published allocation useless to anyone else. The executor is called directly because the library
    /// hardcodes `msg.sender` as the user, which inside a token callback is the token — an identity every
    /// holder of that token can speak as.
    ///
    /// Requiring a proof is what excludes `fromExternal`'s already-allowed-handle branch, which asks only
    /// whether a handle is permitted rather than who authored it. That branch would admit any handle the
    /// caller may use, and this router holds permanent ACL over every amount ever transferred to it (an
    /// ERC-7984 transfer grants both counterparties standing rights over the amount it moved, and emits it
    /// as an indexed event topic). Attribution, not permission, is the currency here.
    function _verifyAllocation(address operator, externalEuint64 amount, bytes memory inputProof)
        private
        returns (euint64)
    {
        require(inputProof.length != 0, MissingInputProof());
        return euint64.wrap(
            IFHEVMExecutor(Impl.getCoprocessorConfig().CoprocessorAddress).verifyInput(
                externalEuint64.unwrap(amount), operator, inputProof, FheType.Uint64
            )
        );
    }

    /// @dev Momentary operator grant; sweep enforces balance. `batcher` is an arbitrary caller-named
    /// address that gains rights over `amount`, so `amount` must always be a `_verifyAllocation` result —
    /// a handle attributable to the account whose leg this is, and therefore theirs to expose.
    function _joinThroughBatcher(address batcher, IERC7984ERC20Wrapper token, address beneficiary, euint64 amount)
        private
    {
        FHE.allowTransient(amount, batcher);
        token.setOperator(batcher, uint48(block.timestamp));
        IVaultBatcherConfidential(batcher).join(beneficiary, externalEuint64.wrap(euint64.unwrap(amount)), "");
        token.setOperator(batcher, 0);
    }

    /// @dev Return the router's full `token` balance to `to` (refunds partial or declined joins).
    /// `remainder` comes back from `token`, so it is granted nothing here: a wrapper already holds
    /// standing rights over the balance handles it writes, leaving the grant useful only to a caller-named
    /// contract returning a handle it was never entitled to.
    ///
    /// Delivery is not verifiable on-chain (the transfer result is encrypted), so emptying the router
    /// relies on every listed wrapper being all-or-nothing: a transfer of the full balance either moves
    /// it all or reverts. A wrapper that can silently resolve a restricted transfer to encrypted zero
    /// (e.g. freezable or hooked extensions) would strand the remainder here, for the next fan-out of
    /// that token to sweep to a different beneficiary — such wrappers are incompatible with this router
    /// and must not be routed through it, registry-listed or not (INVARIANTS P-09i).
    function _sweep(IERC7984ERC20Wrapper token, address to) private {
        euint64 remainder = token.confidentialBalanceOf(address(this));
        token.confidentialTransfer(to, remainder);
    }
}
