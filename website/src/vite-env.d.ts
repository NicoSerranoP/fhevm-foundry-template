/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SEPOLIA_RPC_URL?: string;
  readonly VITE_CUSDC_ADDRESS?: string;
  readonly VITE_CSHARE_ADDRESS?: string;
  readonly VITE_DEPOSIT_BATCHER_ADDRESS?: string;
  readonly VITE_REDEEM_BATCHER_ADDRESS?: string;
  readonly VITE_DEPLOY_BLOCK?: string;
  /** The in-browser keeper's key: ships in the bundle, so a throwaway key funded for gas only */
  readonly VITE_KEEPER_PRIVATE_KEY?: string;
  /** The demo walkthrough's faucet key: funds each throwaway demo account with a little Sepolia ETH (ships in the bundle) */
  readonly VITE_DEMO_PRIVATE_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
