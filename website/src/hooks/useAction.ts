import { useCallback, useRef, useState } from "react";
import type { Hex } from "viem";

import { useToast } from "./useToast";
import { describeError, isUserRejection } from "../lib/errors";

/** What an action reports while it runs: the step the button shows, and its transaction once sent */
export interface ActionContext {
  step(label: string): void;
  tx(hash: Hex): void;
}

interface ActionState {
  pending: boolean;
  step?: string;
  error?: string;
  txHash?: Hex;
}

interface RunOptions<T> {
  /** Toast shown when the action succeeds */
  success?: string | ((result: T) => string);
  successBody?: string | ((result: T) => string | undefined);
}

/**
 * One on-chain action behind one button: it locks on click, names each step while it runs (encrypting,
 * signing, confirming), and keeps its error next to the button until the next attempt. Each button owns its
 * own action, so two buttons never share a pending state.
 */
export function useAction() {
  const [state, setState] = useState<ActionState>({ pending: false });
  const running = useRef(false);
  const toast = useToast();

  const run = useCallback(
    async <T>(fn: (ctx: ActionContext) => Promise<T>, options: RunOptions<T> = {}): Promise<T | undefined> => {
      if (running.current) return undefined;
      running.current = true;
      let txHash: Hex | undefined;
      setState({ pending: true, step: "Preparing…" });
      const ctx: ActionContext = {
        step: (label) => setState((s) => ({ ...s, step: label })),
        tx: (hash) => {
          txHash = hash;
          setState((s) => ({ ...s, txHash: hash }));
        },
      };
      try {
        const result = await fn(ctx);
        setState({ pending: false, txHash });
        if (options.success) {
          const title = typeof options.success === "function" ? options.success(result) : options.success;
          const body = typeof options.successBody === "function" ? options.successBody(result) : options.successBody;
          toast.push({ kind: "success", title, body, txHash });
        }
        return result;
      } catch (error) {
        console.error(error);
        if (isUserRejection(error)) {
          setState({ pending: false });
          toast.push({ kind: "info", title: "Cancelled in your wallet" });
        } else {
          setState({ pending: false, error: describeError(error), txHash });
        }
        return undefined;
      } finally {
        running.current = false;
      }
    },
    [toast],
  );

  const reset = useCallback(() => setState({ pending: false }), []);

  return { ...state, run, reset };
}

export type Action = ReturnType<typeof useAction>;
