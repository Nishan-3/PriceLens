import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "");
  // Dev-only proxy target for same-origin API calls; never shipped to the browser.
  const proxyTarget = env.VITE_DEV_API_TARGET || "http://127.0.0.1:4000";
  const port = Number(env.VITE_DEV_PORT || 5173);
  const proxy = {
    "/api": { target: proxyTarget, changeOrigin: true },
    "/health": { target: proxyTarget, changeOrigin: true },
    "/ready": { target: proxyTarget, changeOrigin: true },
  };

  return {
    plugins: [react()],
    server: { port, strictPort: true, proxy },
    preview: { port, strictPort: true, proxy },
    build: { sourcemap: false, target: "es2022" },
    test: {
      environment: "jsdom",
      setupFiles: ["./src/test/setup.ts"],
      include: ["src/**/*.test.{ts,tsx}"],
      css: { modules: { classNameStrategy: "non-scoped" } },
    },
  };
});
