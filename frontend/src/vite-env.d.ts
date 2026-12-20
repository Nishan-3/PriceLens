/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Absolute API origin for production builds; empty = same origin (recommended, via proxy). */
  readonly VITE_API_BASE_URL?: string;
  /** "true" enables explicit, visibly labelled mock data. Never enable in production. */
  readonly VITE_USE_MOCKS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
