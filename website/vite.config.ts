import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * Cross-origin isolation lets the Zama SDK's WASM use SharedArrayBuffer and run FHE encryption on several
 * threads; without it the SDK falls back to a single thread. Production hosting must send the same headers
 * (see vercel.json / public/_headers).
 */
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  plugins: [react()],
  // GitHub Project Pages is hosted below /<repository>/.
  // Keep the default "/" for local development and other hosts.
  base: process.env.BASE_PATH || "/",
  // The SDK spawns its encryption worker as a module worker
  worker: { format: "es" },
  server: { headers: isolation },
  preview: { headers: isolation },
});
