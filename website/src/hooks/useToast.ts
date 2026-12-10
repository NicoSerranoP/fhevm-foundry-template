import { createContext, useContext } from "react";
import type { Hex } from "viem";

export type ToastKind = "success" | "error" | "info";

export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  body?: string;
  txHash?: Hex;
}

export interface ToastApi {
  push(toast: Omit<Toast, "id">): void;
}

export const ToastContext = createContext<ToastApi>({ push: () => {} });

export const useToast = () => useContext(ToastContext);
