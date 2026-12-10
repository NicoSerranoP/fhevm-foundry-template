import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { Abi, Address, ContractFunctionArgs, ContractFunctionName } from "viem";
import { useAccount } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";

import { wagmiConfig } from "../config/wagmi";
import type { ActionContext } from "./useAction";

type Mutability = "nonpayable" | "payable";

/**
 * Sends a contract call the safe way: simulate first, so a revert shows as a readable error before the
 * wallet ever opens, then sign, wait for the receipt, and refresh every read.
 */
export function useContractTx() {
  const { address: account } = useAccount();
  const queryClient = useQueryClient();

  return useCallback(
    async <
      const abi extends Abi,
      functionName extends ContractFunctionName<abi, Mutability>,
      args extends ContractFunctionArgs<abi, Mutability, functionName>,
    >(
      ctx: ActionContext,
      call: { address: Address; abi: abi; functionName: functionName; args: args; value?: bigint },
      labels: { confirm?: string; wait?: string } = {},
    ) => {
      if (!account) throw new Error("Connect your wallet first.");
      ctx.step("Checking…");
      const { request } = await simulateContract(wagmiConfig, { ...call, account } as never);
      ctx.step(labels.confirm ?? "Confirm in your wallet…");
      const hash = await writeContract(wagmiConfig, request as never);
      ctx.tx(hash);
      ctx.step(labels.wait ?? "Waiting for confirmation…");
      const receipt = await waitForTransactionReceipt(wagmiConfig, { hash });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      await queryClient.invalidateQueries();
      return receipt;
    },
    [account, queryClient],
  );
}
