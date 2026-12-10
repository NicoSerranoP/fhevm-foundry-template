/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SEPOLIA_RPC_URL?: string;
  readonly VITE_CUSDC_ADDRESS?: string;
  readonly VITE_CSHARE_ADDRESS?: string;
  readonly VITE_DEPOSIT_BATCHER_ADDRESS?: string;
  readonly VITE_REDEEM_BATCHER_ADDRESS?: string;
  readonly VITE_DEPLOY_BLOCK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
