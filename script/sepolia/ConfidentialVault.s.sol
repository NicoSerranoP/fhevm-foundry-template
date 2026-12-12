// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

import {ConfidentialShareWrapper} from "../../src/ConfidentialShareWrapper.sol";
import {VaultBatcher} from "../../src/VaultBatcher.sol";
import {DepositVaultBatcher} from "../../src/DepositVaultBatcher.sol";
import {RedeemVaultBatcher} from "../../src/RedeemVaultBatcher.sol";

import {IShareToken} from "centrifuge-protocol/src/token/interfaces/IShareToken.sol";

import {CentrifugeContext} from "./CentrifugeContext.sol";
import {IMintableERC20} from "./IMintableERC20.sol";

import {VmSafe, console} from "forge-std/Script.sol";

/// @notice Deploys the Zama Confidential Vault over the Centrifuge pool and drives it. It replaces the fork's
///         VaultInvestor: the batchers are the vault's controllers, so the fork's ManagerActions (and
///         PoolManager.s.sol here) take a batcher's address as the investor.
///
///         cUSDC is Zama's own (CentrifugeContext.CUSDC), over the Sepolia USDC the pool takes; this project
///         deploys cShare, the wrapper of the pool's share token, and the two batchers.
///
///         `side` is "deposit" (cUSDC -> cShare) or "redeem" (cShare -> cUSDC).
///
///         deploy(owner)                                  cShare and both batchers          (once; the batch
///                                                        window and cancel deadline come from MIN_BATCH_AGE and
///                                                        CALLBACK_DEADLINE, see {deploy})
///         shield(amount)                                 mints USDC and wraps it to cUSDC  (anyone, public;
///                                                        at most 1,000,000 USDC a call)
///         join(side)                                     joins with the whole balance      (anyone)
///         dispatch(side)                                 closes the open batch             (anyone)
///         settle(side, batchId, cleartext, proof)        requests, then later claims       (anyone)
///         claim(side, batchId, account)                  sends account its output          (anyone)
///         quit(side, batchId)                            refund, before dispatch or after a cancel
///         cancel(side, batchId)                          asks the vault to cancel          (owner; anyone once
///                                                        the request is callbackDeadline old)
///         status(side)                                   where the batches and the vault stand
///
///         `settle` takes the KMS's public decryption of `unwrapRequestId(batchId)`, its cleartext and proof,
///         which the relayer serves (Zama SDK `publicDecrypt`): a forge script cannot decrypt on Sepolia. The
///         same pair serves both calls: the first sends the vault request, the second claims it once fulfilled.
///
///         `join` sends the signer's whole confidential balance, a handle the signer may already use, because a
///         forge script cannot encrypt a new amount either. The app encrypts any amount with the Zama SDK and
///         calls `confidentialTransferAndCall(batcher, encryptedAmount, inputProof, "")` on the from-token.
contract ConfidentialVault is CentrifugeContext {
    /// @dev Default batch window, in seconds: short, for a demo. A longer window gathers more participants per
    ///      batch, so each batch's decrypted total says less about any one of them.
    uint256 internal constant DEFAULT_MIN_BATCH_AGE = 2 minutes;

    /// @dev Default time the pool manager has to settle a batch's request before anyone may cancel it, in seconds
    uint256 internal constant DEFAULT_CALLBACK_DEADLINE = 1 days;

    /// @notice Deploys cShare and both batchers, owned by `owner`. Both batchers take their timings from the
    ///         environment (forge.sh reads them from .env), in seconds:
    ///         MIN_BATCH_AGE       how long a batch stays open before it can be dispatched (default 120)
    ///         CALLBACK_DEADLINE   how long the pool manager has before anyone may cancel a request (default 86400)
    ///         and, in the vault's asset units:
    ///         MIN_ASSETS          the least value a batch puts through the vault (default one whole unit: 1e6,
    ///                             1 USDC). A split fill worth less goes to the next batch, so keep it small.
    ///         All are immutable in the batchers: changing them means deploying again.
    function deploy(address owner) external {
        _load();
        uint256 minBatchAge = vm.envOr("MIN_BATCH_AGE", DEFAULT_MIN_BATCH_AGE);
        uint256 callbackDeadline = vm.envOr("CALLBACK_DEADLINE", DEFAULT_CALLBACK_DEADLINE);
        uint256 minAssets = vm.envOr("MIN_ASSETS", 10 ** uint256(IERC20Metadata(usdc).decimals()));
        // The batchers reject zeros too; failing here says why before anything is sent
        require(minBatchAge != 0, "MIN_BATCH_AGE must be above 0");
        require(callbackDeadline != 0, "CALLBACK_DEADLINE must be above 0");
        require(minAssets != 0, "MIN_ASSETS must be above 0");
        // DepositVaultBatcher checks this too; failing here says why before anything is sent
        require(CUSDC.underlying() == usdc, "Zama's cUSDC does not wrap the pool's USDC");

        vm.startBroadcast();
        ConfidentialShareWrapper cShare =
            new ConfidentialShareWrapper(IShareToken(shareToken), "Confidential Test Share", "cTSHARE", "");
        DepositVaultBatcher depositBatcher =
            new DepositVaultBatcher(vault, CUSDC, cShare, minBatchAge, callbackDeadline, minAssets, owner);
        RedeemVaultBatcher redeemBatcher =
            new RedeemVaultBatcher(vault, cShare, CUSDC, minBatchAge, callbackDeadline, minAssets, owner);
        vm.stopBroadcast();

        console.log("cUSDC           %s", address(CUSDC));
        console.log("cShare          %s", address(cShare));
        console.log("deposit batcher %s", address(depositBatcher));
        console.log("redeem batcher  %s", address(redeemBatcher));
        console.log("minBatchAge     %s s", minBatchAge);
        console.log("callbackDeadline %s s", callbackDeadline);
        console.log("minAssets       %s", minAssets);

        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            vm.createDir(string.concat("deployments/sepolia-", id), true);
            // The deployment record the other scripts and the app read; fs_permissions confines it to deployments/
            // forge-lint: disable-next-line(unsafe-cheatcode)
            vm.writeFile(
                _vaultRecordPath(),
                string.concat(
                    "{\"cUSDC\":\"",
                    vm.toString(address(CUSDC)),
                    "\",\"cShare\":\"",
                    vm.toString(address(cShare)),
                    "\",\"depositBatcher\":\"",
                    vm.toString(address(depositBatcher)),
                    "\",\"redeemBatcher\":\"",
                    vm.toString(address(redeemBatcher)),
                    "\",\"owner\":\"",
                    vm.toString(owner),
                    "\",\"minBatchAge\":",
                    vm.toString(minBatchAge),
                    ",\"callbackDeadline\":",
                    vm.toString(callbackDeadline),
                    "}"
                )
            );
        }
    }

    function shield(uint256 amount) external {
        _load();

        vm.startBroadcast();
        IMintableERC20(usdc).mint(msg.sender, amount);
        IMintableERC20(usdc).approve(address(CUSDC), amount);
        CUSDC.wrap(msg.sender, amount);
        vm.stopBroadcast();
    }

    function join(string calldata side) external {
        VaultBatcher batcher = _batcher(side);
        IERC7984ERC20Wrapper token = batcher.fromToken();

        vm.startBroadcast();
        token.confidentialTransferAndCall(address(batcher), token.confidentialBalanceOf(msg.sender), "");
        vm.stopBroadcast();
    }

    function dispatch(string calldata side) external {
        VaultBatcher batcher = _batcher(side);
        uint256 batchId = batcher.currentBatchId();

        vm.startBroadcast();
        batcher.dispatchBatch();
        vm.stopBroadcast();

        console.log("Dispatched batch %s; publicly decrypt its aggregate:", batchId);
        console.logBytes32(batcher.unwrapRequestId(batchId));
    }

    function settle(string calldata side, uint256 batchId, uint64 cleartext, bytes calldata proof) external {
        VaultBatcher batcher = _batcher(side);

        vm.startBroadcast();
        batcher.dispatchBatchCallback(batchId, cleartext, proof);
        vm.stopBroadcast();
    }

    function claim(string calldata side, uint256 batchId, address account) external {
        VaultBatcher batcher = _batcher(side);

        vm.startBroadcast();
        batcher.claim(batchId, account);
        vm.stopBroadcast();
    }

    function quit(string calldata side, uint256 batchId) external {
        VaultBatcher batcher = _batcher(side);

        vm.startBroadcast();
        batcher.quit(batchId);
        vm.stopBroadcast();
    }

    function cancel(string calldata side, uint256 batchId) external {
        VaultBatcher batcher = _batcher(side);

        vm.startBroadcast();
        batcher.cancelRequest(batchId);
        vm.stopBroadcast();
    }

    function status(string calldata side) external {
        VaultBatcher batcher = _batcher(side);
        uint256 current = batcher.currentBatchId();

        console.log(
            "Open batch %s, dispatchable from %s (now %s)", current, batcher.batchReadyAt(current), block.timestamp
        );
        console.log("Batches worth under %s (vault asset units) are cancelled, not requested", batcher.minAssets());
        if (current > 1) {
            uint256 last = current - 1;
            BatcherConfidential.BatchState state = batcher.batchState(last);
            console.log(
                "Batch %s: state %s, requested from the vault: %s", last, uint256(state), batcher.requested(last)
            );
            if (batcher.requested(last)) {
                console.log("  anyone may cancel its request from %s", batcher.cancelableAt(last));
            }
            console.log(
                "  exchange rate %s, refund rate %s (9 decimals), unwrap request:",
                batcher.exchangeRate(last),
                batcher.refundRate(last)
            );
            console.logBytes32(batcher.unwrapRequestId(last));
        }

        address controller = address(batcher);
        console.log("Vault, controller %s:", controller);
        console.log(
            "  pending deposit %s, claimable shares %s",
            vault.pendingDepositRequest(0, controller),
            vault.maxMint(controller)
        );
        console.log(
            "  pending redeem %s, claimable assets %s",
            vault.pendingRedeemRequest(0, controller),
            vault.maxWithdraw(controller)
        );
    }

    function _batcher(string calldata side) internal returns (VaultBatcher) {
        _load();
        bytes32 key = keccak256(bytes(side));
        if (key == keccak256("deposit")) return VaultBatcher(_vaultRecordAddress("depositBatcher"));
        if (key == keccak256("redeem")) return VaultBatcher(_vaultRecordAddress("redeemBatcher"));
        revert("side is deposit or redeem");
    }
}
