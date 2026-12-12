import type { Side } from "../config/deployment";

/** The batch steps, in order, that each side of the demo goes through */
export const SIDE_STEPS = [
  "join",
  "window",
  "dispatch",
  "decrypt",
  "approve",
  "fulfil",
  "deliver",
  "settle",
  "claim",
  "reveal",
] as const;
export type SideStep = (typeof SIDE_STEPS)[number];

export type StepId =
  | "setup.account"
  | "setup.fund"
  | "setup.key"
  | "setup.mint"
  | "setup.shield"
  | `${Side}.${SideStep}`
  | "finish.unshield"
  | "finish.sweep"
  | "done";

/** Every step of the walkthrough, in the order it runs */
export const STEP_ORDER: StepId[] = [
  "setup.account",
  "setup.fund",
  "setup.key",
  "setup.mint",
  "setup.shield",
  ...SIDE_STEPS.map((s) => `deposit.${s}` as StepId),
  ...SIDE_STEPS.map((s) => `redeem.${s}` as StepId),
  "finish.unshield",
  "finish.sweep",
  "done",
];

export const stepIndex = (step: StepId) => STEP_ORDER.indexOf(step);

export const sideStep = (side: Side, step: SideStep): StepId => `${side}.${step}` as StepId;

/** The side and batch step of a side step id, or undefined for setup/finish steps */
export function splitStep(step: StepId): { side: Side; step: SideStep } | undefined {
  const [head, tail] = step.split(".");
  if (head === "deposit" || head === "redeem") return { side: head, step: tail as SideStep };
  return undefined;
}
