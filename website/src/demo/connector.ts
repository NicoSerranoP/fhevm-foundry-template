import {
  getAddress,
  hexToBigInt,
  keccak256,
  numberToHex,
  SwitchChainError,
  type Address,
  type Hex,
  type TypedDataDefinition,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { createConnector } from "wagmi";

import { demoPublicClient, walletFor } from "./clients";
import { CONNECTOR_ID, CONNECTOR_TYPE } from "./config";
import { getSession, updateSession } from "./session";
import type { StepId } from "./steps";

/**
 * The demo account as a wagmi connector, so the whole app (balances, privacy key, "Your batches", every action
 * hook) works for the throwaway account exactly as for a browser wallet.
 *
 * Its EIP-1193 provider is the only place the throwaway key signs. wagmi's default connector client sends through
 * it, and `useContractTx` passes the account as an address, which viem turns into a json-rpc account and sends as
 * `eth_sendTransaction` (viem/actions/wallet/sendTransaction.js) whatever client it is given: so the provider
 * signs that itself, and records each transaction (hash and nonce) in the session before broadcasting it.
 */

class ProviderRpcError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** The step the runner is acting on: the provider files the transactions it signs under it */
let activeStep: StepId | undefined;
export function setActiveStep(step: StepId | undefined) {
  activeStep = step;
}

type TxListener = (hash: Hex, step: StepId | undefined) => void;
const txListeners = new Set<TxListener>();
/** Called with every transaction the demo account broadcasts */
export function onDemoTx(listener: TxListener): () => void {
  txListeners.add(listener);
  return () => txListeners.delete(listener);
}

interface TxParams {
  from?: Address;
  to?: Address;
  data?: Hex;
  input?: Hex;
  value?: Hex;
  gas?: Hex;
}

export interface DemoProvider {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  on(event: string, listener: (...args: unknown[]) => void): void;
  removeListener(event: string, listener: (...args: unknown[]) => void): void;
}

function createDemoProvider(key: Hex | undefined): DemoProvider {
  const account = key ? privateKeyToAccount(key) : undefined;
  const wallet = key ? walletFor(key) : undefined;

  const requireAccount = () => {
    if (!account || !wallet) throw new ProviderRpcError(4900, "The demo account is not running.");
    return { account, wallet };
  };

  async function sendTransaction(tx: TxParams): Promise<Hex> {
    const { account, wallet } = requireAccount();
    if (tx.from && getAddress(tx.from) !== account.address)
      throw new ProviderRpcError(4100, "The demo account can only send its own transactions.");
    const data = tx.data ?? tx.input;
    const value = tx.value ? hexToBigInt(tx.value) : 0n;
    const [estimate, nonce] = await Promise.all([
      tx.gas
        ? Promise.resolve(hexToBigInt(tx.gas))
        : demoPublicClient.estimateGas({ account: account.address, to: tx.to, data, value }),
      demoPublicClient.getTransactionCount({ address: account.address, blockTag: "pending" }),
    ]);
    // FHE transactions cost 1.2-3M gas and the batch can move between estimate and inclusion: keep a margin
    const gas = tx.gas ? estimate : (estimate * 125n) / 100n;
    const request = await wallet.prepareTransactionRequest({ to: tx.to, data, value, gas, nonce });
    const serialized = await wallet.signTransaction(request);
    const hash = keccak256(serialized);
    const step = activeStep;
    // Filed before the broadcast: a reload from here on waits for this hash instead of sending again
    if (step) updateSession((s) => ({ ...s, pending: { step, hash, nonce, sentAt: Date.now() } }));
    try {
      await demoPublicClient.sendRawTransaction({ serializedTransaction: serialized });
    } catch (error) {
      // A fallback RPC may see a transaction the first one accepted before failing to answer
      if (!/already known|known transaction/i.test(String((error as Error)?.message))) {
        updateSession((s) => (s.pending?.hash === hash ? { ...s, pending: undefined } : s));
        throw error;
      }
    }
    for (const listener of txListeners) listener(hash, step);
    return hash;
  }

  async function request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
    const args = (Array.isArray(params) ? params : []) as unknown[];
    switch (method) {
      case "eth_accounts":
      case "eth_requestAccounts":
        return account ? [account.address] : [];
      case "eth_chainId":
        return numberToHex(sepolia.id);
      case "net_version":
        return String(sepolia.id);
      case "wallet_switchEthereumChain": {
        const chainId = Number((args[0] as { chainId?: string } | undefined)?.chainId);
        if (chainId !== sepolia.id) throw new ProviderRpcError(4902, "The demo account runs on Sepolia only.");
        return null;
      }
      case "eth_sendTransaction":
      case "wallet_sendTransaction":
        return sendTransaction(args[0] as TxParams);
      case "eth_signTypedData_v4": {
        const { account } = requireAccount();
        const raw = args[1];
        const typed = (typeof raw === "string" ? JSON.parse(raw) : raw) as TypedDataDefinition & {
          types: Record<string, unknown>;
        };
        // viem derives the domain type itself
        const { EIP712Domain: _domain, ...types } = typed.types;
        return account.signTypedData({ ...typed, types } as TypedDataDefinition);
      }
      case "personal_sign": {
        const { account } = requireAccount();
        return account.signMessage({ message: { raw: args[0] as Hex } });
      }
      case "eth_sign":
      case "wallet_getCapabilities":
      case "wallet_sendCalls":
      case "wallet_getCallsStatus":
      case "wallet_showCallsStatus":
      case "wallet_watchAsset":
      case "wallet_addEthereumChain":
        // 4200 "unsupported method": the Zama SDK's wagmi adapter treats it as "not a smart wallet" and stays quiet
        throw new ProviderRpcError(4200, `The demo account does not support ${method}.`);
      default:
        return demoPublicClient.request({ method, params } as never);
    }
  }

  return { request, on: () => {}, removeListener: () => {} };
}

let cached: { address?: Address; provider: DemoProvider } | undefined;

function providerForSession(): DemoProvider {
  const session = getSession();
  if (!cached || cached.address !== session?.address) {
    cached = { address: session?.address, provider: createDemoProvider(session?.key) };
  }
  return cached.provider;
}

/**
 * Registered once in the wagmi config, and hidden from the wallet list: it signs for whichever throwaway account
 * the running demo session holds, and wagmi's reconnect brings it back after a reload while a session exists.
 */
export function demoConnector() {
  let connected = false;
  return createConnector<DemoProvider>((config) => ({
    id: CONNECTOR_ID,
    name: "Demo account",
    type: CONNECTOR_TYPE,
    async connect(parameters) {
      const session = getSession();
      if (!session) throw new ProviderRpcError(4001, "No demo is running.");
      connected = true;
      const address = session.address;
      const accounts = parameters?.withCapabilities ? [{ address, capabilities: {} }] : [address];
      return { accounts: accounts as never, chainId: sepolia.id };
    },
    async disconnect() {
      connected = false;
    },
    async getAccounts() {
      const session = getSession();
      if (!session || !connected) return [];
      return [session.address];
    },
    async getChainId() {
      return sepolia.id;
    },
    async getProvider() {
      return providerForSession();
    },
    async isAuthorized() {
      return !!getSession();
    },
    async switchChain({ chainId }) {
      if (chainId !== sepolia.id) throw new SwitchChainError(new Error("The demo account runs on Sepolia only."));
      return config.chains.find((c) => c.id === chainId) ?? sepolia;
    },
    onAccountsChanged() {},
    onChainChanged() {},
    onDisconnect() {
      connected = false;
      config.emitter.emit("disconnect");
    },
  }));
}
