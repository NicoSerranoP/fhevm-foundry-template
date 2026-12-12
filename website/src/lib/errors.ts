import {
  BalanceCheckUnavailableError,
  ChainMismatchError,
  DecryptionFailedError,
  EncryptionFailedError,
  HcuBlockLimitExceededError,
  InsufficientConfidentialBalanceError,
  InsufficientERC20BalanceError,
  NoCiphertextError,
  NotEntitledError,
  RelayerRequestFailedError,
  RpcRateLimitError,
  SigningRejectedError,
  TransactionOutcomeUnknownError,
  TransactionRevertedError,
  UnshieldAlreadyFinalizedError,
} from "@zama-fhe/sdk";
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

import { formatTime } from "./format";

const STATE_NAMES = ["open", "dispatched", "settled", "cancelled"];

/** The contracts' custom errors, in words a depositor understands */
const REVERTS: Record<string, (args: readonly unknown[]) => string> = {
  // VaultBatcher
  BatchTooYoung: ([id, readyAt]) =>
    `Batch #${id} stays open for deposits until ${formatTime(Number(readyAt))}; it can be dispatched after that.`,
  BatchInFlight: ([id]) =>
    `Batch #${id} is still being settled by the Centrifuge vault. The next batch can go once it settles.`,
  EmptyBatch: ([id]) => `Nobody has joined batch #${id} yet, so there is nothing to dispatch.`,
  RequestNotSettled: ([id]) =>
    `The pool manager has not fulfilled batch #${id}'s request yet. Settling becomes possible once they do.`,
  InvalidMinBatchAge: () => "The batch window must be above zero.",
  InvalidMinAssets: () => "The minimum batch value must be above zero.",
  CancelTooEarly: ([id, at]) =>
    `The pool manager still has until ${formatTime(Number(at))} to settle batch #${id}; anyone may cancel its request after that.`,
  // BatcherConfidential
  BatchUnexpectedState: ([id, state]) =>
    `Batch #${id} is ${STATE_NAMES[Number(state)] ?? "in another state"}, so this action is not available for it.`,
  ZeroDeposits: ([id]) => `You have no deposit in batch #${id}.`,
  BatchNonexistent: ([id]) => `Batch #${id} does not exist yet.`,
  InvalidExchangeRate: ([id]) => `Batch #${id} would settle at a zero exchange rate.`,
  OwnableUnauthorizedAccount: () => "Only the vault's owner can do this.",
  // ERC-7984 wrapper
  TransferRestricted: () => "The pool's transfer rules block this: one of the two accounts is frozen or not a member.",
  InvalidUnwrapRequest: () => "That unshield was already completed.",
  ERC7984UnauthorizedSpender: () => "This wallet is not allowed to move those tokens.",
  ERC7984TotalSupplyOverflow: () => "The confidential token cannot hold that much.",
  // Centrifuge
  NotManager: () => "Only the pool manager can do this.",
  NotAuthorized: () => "This wallet is not authorized for that call.",
  InsufficientPending: () => "That is more than is pending at the pool, or nothing is pending.",
  ManagerCallUnexpectedValue: () => "The call carried the wrong gas payment for Centrifuge.",
  EpochNotFound: () => "There is no epoch to process yet: approve first.",
  IssuanceRequired: () => "Issue the shares for the approved deposits first.",
  RevocationRequired: () => "Revoke the shares for the approved redemptions first.",
  NoOrderFound: () => "There is nothing to notify for this investor yet.",
  ZeroApprovalAmount: () => "Approve an amount above zero.",
  EpochNotInSequence: () => "Process the pool's epochs in order: refresh and try again.",
  NoPendingRequest: () => "The vault has no pending request to act on: refresh, it may have settled already.",
  CancellationIsPending: () => "A cancellation of this request is already on its way.",
  CancellationQueued: () =>
    "The pool manager already queued a cancellation of this request, which the vault cannot take: it stays blocked until the manager approves the rest.",
  CancellationInitializationRequired: () => "The investor has to cancel a request once before the manager can force one.",
  TransferNotAllowed: () => "The pool's transfer restrictions block this request.",
};

function revertMessage(error: BaseError): string | undefined {
  const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
  if (!(revert instanceof ContractFunctionRevertedError)) return undefined;
  const name = revert.data?.errorName;
  if (name && REVERTS[name]) return REVERTS[name](revert.data?.args ?? []);
  if (name) return `The contract refused: ${name}.`;
  return revert.reason ? `The contract refused: ${revert.reason}.` : undefined;
}

/** The head of a long SDK or RPC message, without its request dump */
function firstSentence(message: string): string {
  const head = message.split("\n")[0].split(/ (?:status|url|method|jobId|Version): /)[0];
  return head.length > 220 ? `${head.slice(0, 217)}…` : head;
}

/** A message for an error the user can act on, never a raw selector or stack */
export function describeError(error: unknown): string {
  if (error instanceof SigningRejectedError) return "You rejected the request in your wallet.";
  if (error instanceof InsufficientConfidentialBalanceError) return "Your confidential balance is too low for that.";
  if (error instanceof InsufficientERC20BalanceError) return "Your public USDC balance is too low for that.";
  if (error instanceof BalanceCheckUnavailableError)
    return "Generate your privacy key first, so the app can check your encrypted balance.";
  if (error instanceof EncryptionFailedError) return "Encrypting the amount failed. Try again.";
  if (error instanceof DecryptionFailedError)
    return "The Zama network has not decrypted this value yet. Wait a few seconds and try again.";
  if (error instanceof NoCiphertextError)
    return "The Zama network has not registered this ciphertext yet. It usually catches up within a minute: try again shortly.";
  if (error instanceof NotEntitledError) return "This wallet is not allowed to decrypt that value.";
  if (error instanceof HcuBlockLimitExceededError)
    return "This block is full of encrypted operations. Try again in a few seconds.";
  if (error instanceof TransactionOutcomeUnknownError)
    return "The transaction was sent but its outcome is unknown yet. Check the explorer before retrying.";
  if (error instanceof RelayerRequestFailedError) return "The Zama relayer did not answer. Try again in a moment.";
  if (error instanceof RpcRateLimitError) return "The RPC is rate limiting requests. Wait a moment and try again.";
  if (error instanceof ChainMismatchError) return "Switch your wallet to Sepolia.";
  if (error instanceof UnshieldAlreadyFinalizedError) return "That unshield already completed.";

  // SDK transaction errors wrap viem's: look through them for a revert reason
  const viemError = findViemError(error);
  if (viemError) {
    if (viemError.walk((e) => e instanceof UserRejectedRequestError))
      return "You rejected the request in your wallet.";
    const revert = revertMessage(viemError);
    if (revert) return revert;
    if (/insufficient funds/i.test(viemError.message)) return "Not enough Sepolia ETH to pay for gas.";
    return viemError.shortMessage;
  }
  if (error instanceof TransactionRevertedError) return "The transaction reverted on chain.";
  if (error instanceof Error) return firstSentence(error.message);
  return "Something went wrong.";
}

function findViemError(error: unknown): BaseError | undefined {
  let current: unknown = error;
  for (let depth = 0; current && depth < 8; depth++) {
    if (current instanceof BaseError) return current;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** True when the wallet rejected: not worth a red error, the user chose it */
export function isUserRejection(error: unknown): boolean {
  if (error instanceof SigningRejectedError) return true;
  const viemError = findViemError(error);
  return !!viemError?.walk((e) => e instanceof UserRejectedRequestError);
}
