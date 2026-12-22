/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Absolute API origin for production builds; empty = same origin (recommended, via proxy). */
  readonly VITE_API_BASE_URL?: string;
  /** "true" enables explicit, visibly labelled mock data. Never enable in production. */
  readonly VITE_USE_MOCKS?: string;
  /** "true" shows the beta notice and a homepage suited to a small catalog. */
  readonly VITE_BETA?: string;
  /** Request timeout; raise it when the API host sleeps while idle. Default 15000. */
  readonly VITE_API_TIMEOUT_MS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
