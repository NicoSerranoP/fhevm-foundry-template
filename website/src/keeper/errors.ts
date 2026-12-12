// How the keeper reads failures. Every visitor's tab runs the same key, so most failures mean another keeper got
// there first: a step that is already done reverts in simulation, and two sends with the same nonce collide.
import { BaseError, ContractFunctionRevertedError, decodeErrorResult, type Abi, type Hex } from "viem";

import { asyncVaultAbi, batchRequestManagerAbi, batcherAbi, hubAbi } from "../abi/generated.ts";

export type FailureKind =
  /** The contract refused: the step is already done, not due yet, or someone else is doing it */
  | "revert"
  /** Another sender with the same key won the nonce: nonce too low, already known, replacement underpriced */
  | "race"
  /** The keeper cannot pay for gas */
  | "funds"
  /** RPC or relayer trouble: rate limits, timeouts, resets. Retry later. */
  | "transient"
  | "unknown";

export interface Failure {
  kind: FailureKind;
  /** The decoded custom error, for a revert that carried one */
  errorName?: string;
  message: string;
}

/** Every custom error the keeper's calls can bubble up, so reverts through `Hub.managerCall` decode too */
const ERRORS = [...batcherAbi, ...hubAbi, ...batchRequestManagerAbi, ...asyncVaultAbi].filter(
  (item) => item.type === "error",
) as Abi;

const RACE = /nonce too low|nonce has already been used|already known|known transaction|replacement transaction underpriced|transaction underpriced|nonce.*(?:lower|already)/i;
const FUNDS = /insufficient funds/i;
const TRANSIENT =
  /rate ?limit|too many requests|\b429\b|timed? ?out|timeout|fetch failed|failed to fetch|network ?error|socket|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|503|502|504|service unavailable|bad gateway|header not found|missing trie node/i;

function shortMessage(error: unknown): string {
  if (error instanceof BaseError) return error.shortMessage || error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

function fullMessage(error: unknown): string {
  if (error instanceof BaseError) return `${error.shortMessage}\n${error.details ?? ""}\n${error.message}`;
  if (error instanceof Error) return `${error.message}\n${String((error as { cause?: unknown }).cause ?? "")}`;
  return String(error);
}

/** The custom error a revert carried, decoded against every ABI the keeper knows, if any */
function revertName(error: BaseError): string | undefined {
  const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
  if (!reverted) return undefined;
  if (reverted.data?.errorName) return reverted.data.errorName;
  const raw = (reverted as { raw?: Hex }).raw;
  if (raw && raw.length >= 10) {
    try {
      return decodeErrorResult({ abi: ERRORS, data: raw }).errorName;
    } catch {
      return `unknown error ${raw.slice(0, 10)}`;
    }
  }
  return reverted.reason ?? undefined;
}

export function classify(error: unknown): Failure {
  const message = shortMessage(error);
  const full = fullMessage(error);
  if (error instanceof BaseError) {
    const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted) return { kind: "revert", errorName: revertName(error), message };
  }
  if (RACE.test(full)) return { kind: "race", message };
  if (FUNDS.test(full)) return { kind: "funds", message };
  if (/execution reverted|reverted/i.test(full)) return { kind: "revert", message };
  if (TRANSIENT.test(full)) return { kind: "transient", message };
  return { kind: "unknown", message };
}

/** A one-line description for logs and the status */
export const describe = (f: Failure) => (f.errorName ? `${f.errorName}` : f.message.split("\n")[0].slice(0, 200));
