import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ZamaProvider } from "@zama-fhe/react-sdk";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { WagmiProvider } from "wagmi";

import App from "./App.tsx";
import { PrivacyKeyProvider } from "./components/PrivacyKeyProvider";
import { ToastProvider } from "./components/Toasts";
import { wagmiConfig } from "./config/wagmi";
import { zamaConfig } from "./config/zama";
import { DemoProvider } from "./demo/DemoProvider";
import "@fontsource-variable/inter";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 2 } },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <ZamaProvider config={zamaConfig}>
          <ToastProvider>
            <PrivacyKeyProvider>
              <DemoProvider>
                <App />
              </DemoProvider>
            </PrivacyKeyProvider>
          </ToastProvider>
        </ZamaProvider>
      </QueryClientProvider>
    </WagmiProvider>
  </StrictMode>,
);
