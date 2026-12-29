import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App";
import { MOCK_MODE, setMockTransport } from "./api/client";
import { createQueryClient } from "./api/queries";
import "./styles/global.css";

// The homepage's code and the first API answer load side by side instead of one after the other.
if (window.location.pathname === "/") void import("./pages/HomePage");

async function start() {
  if (MOCK_MODE) {
    // Explicit opt-in only (VITE_USE_MOCKS=true); a visible banner is shown in the layout.
    const { mockTransport } = await import("./api/mock");
    setMockTransport(mockTransport);
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <QueryClientProvider client={createQueryClient()}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void start();
