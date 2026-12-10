// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {BatcherConfidential} from "@openzeppelin/confidential-contracts/finance/BatcherConfidential.sol";

import {MockUSDC} from "centrifuge-protocol/script/sepolia/MockUSDC.sol";

import {ConfidentialWrapper} from "../../src/ConfidentialWrapper.sol";
import {VaultBatcher} from "../../src/VaultBatcher.sol";
import {DepositVaultBatcher} from "../../src/DepositVaultBatcher.sol";
import {RedeemVaultBatcher} from "../../src/RedeemVaultBatcher.sol";

import {CentrifugeContext} from "./CentrifugeContext.sol";

import {VmSafe, console} from "forge-std/Script.sol";

/// @notice Deploys the Zama Confidential Vault over the Centrifuge pool and drives it. It replaces the fork's
///         VaultInvestor: the batchers are the vault's controllers, so the fork's ManagerActions (and
///         PoolManager.s.sol here) take a batcher's address as the investor.
///
///         `side` is "deposit" (cUSDC -> cShare) or "redeem" (cShare -> cUSDC).
///
///         deploy(owner, minBatchAge, callbackDeadline)   cUSDC, cShare and both batchers   (once)
///         shield(amount)                                 mints mock USDC and wraps it      (anyone, public)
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
    function deploy(address owner, uint256 minBatchAge, uint256 callbackDeadline) external {
        _load();

        vm.startBroadcast();
        ConfidentialWrapper cUSDC = new ConfidentialWrapper(IERC20(usdc), "Confidential USDC", "cUSDC", "");
        ConfidentialWrapper cShare =
            new ConfidentialWrapper(IERC20(shareToken), "Confidential Test Share", "cTSHARE", "");
        DepositVaultBatcher depositBatcher =
            new DepositVaultBatcher(vault, cUSDC, cShare, minBatchAge, callbackDeadline, owner);
        RedeemVaultBatcher redeemBatcher =
            new RedeemVaultBatcher(vault, cShare, cUSDC, minBatchAge, callbackDeadline, owner);
        vm.stopBroadcast();

        console.log("cUSDC           %s", address(cUSDC));
        console.log("cShare          %s", address(cShare));
        console.log("deposit batcher %s", address(depositBatcher));
        console.log("redeem batcher  %s", address(redeemBatcher));

        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            vm.createDir(string.concat("deployments/sepolia-", id), true);
            vm.writeFile(
                _vaultRecordPath(),
                string.concat(
                    "{\"cUSDC\":\"",
                    vm.toString(address(cUSDC)),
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
        ConfidentialWrapper cUSDC = ConfidentialWrapper(_vaultRecordAddress("cUSDC"));

        vm.startBroadcast();
        MockUSDC(usdc).faucet(msg.sender, amount);
        MockUSDC(usdc).approve(address(cUSDC), amount);
        cUSDC.wrap(msg.sender, amount);
        vm.stopBroadcast();
    }

    function join(string calldata side) external {
        VaultBatcher batcher = _batcher(side);
        ConfidentialWrapper token = ConfidentialWrapper(address(batcher.fromToken()));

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
