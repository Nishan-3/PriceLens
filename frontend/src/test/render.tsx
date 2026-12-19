import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { routes } from "../App";
import { setMockTransport, type ApiResult, type QueryParams } from "../api/client";

export interface Call {
  path: string;
  params: QueryParams;
  signal: AbortSignal | undefined;
}

export type Handler = (call: Call) => Promise<ApiResult<unknown>> | ApiResult<unknown>;

/** Renders the real route tree at `url` with a test transport that records every API call. */
export function renderApp(url: string, handler: Handler) {
  const calls: Call[] = [];
  setMockTransport(async (path, params, signal) => {
    const call = { path, params, signal };
    calls.push(call);
    return handler(call);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const router = createMemoryRouter(routes, { initialEntries: [url] });
  const utils = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...utils, router, calls };
}
