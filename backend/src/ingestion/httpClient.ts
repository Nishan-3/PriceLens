export const PRACTICE_URL =
  "https://webscraper.io/test-sites/e-commerce/static/computers/laptops";
const MAX_BYTES = 2 * 1024 * 1024;

type ErrorCode =
  | "DESTINATION" | "TIMEOUT" | "NETWORK" | "REDIRECT"
  | "FORBIDDEN" | "NOT_FOUND" | "RATE_LIMITED" | "SERVER" | "HTTP"
  | "CONTENT_TYPE" | "UNSUPPORTED_CHARSET" | "BODY_TOO_LARGE";

export class HttpClientError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly status?: number,
    readonly retryAfter: string | null = null,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "HttpClientError";
  }
}

function statusCode(status: number): ErrorCode {
  if (status >= 300 && status < 400) return "REDIRECT";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 429) return "RATE_LIMITED";
  if (status >= 500 && status < 600) return "SERVER";
  return "HTTP";
}

async function readHtml(response: Response): Promise<string> {
  if (!response.ok || response.redirected) {
    const code = response.redirected ? "REDIRECT" : statusCode(response.status);
    // Preserve both forms of Retry-After (delay in seconds or HTTP date).
    throw new HttpClientError(code, `HTTP ${response.status}: ${code}`,
      response.status, response.headers.get("retry-after"));
  }
  const contentType = response.headers.get("content-type") ?? "";
  const type = contentType.split(";", 1)[0]?.trim().toLowerCase();
  if (type !== "text/html") {
    throw new HttpClientError("CONTENT_TYPE", `Expected text/html, received ${type || "no type"}`);
  }

  // Read complete parameters so a semicolon inside a quoted value stays there.
  const parameters = /;\s*([^\s;=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;]*))/g;
  for (const [, name, doubleQuoted, singleQuoted, raw] of contentType.matchAll(parameters)) {
    if (name?.toLowerCase() !== "charset") continue;
    const charset = (doubleQuoted ?? singleQuoted ?? raw ?? "").trim().toLowerCase();
    if (charset !== "utf-8" && charset !== "utf8") {
      throw new HttpClientError("UNSUPPORTED_CHARSET", `Expected UTF-8 HTML, received ${charset || "empty charset"}`);
    }
  }

  const decoder = new TextDecoder();
  let bytes = 0;
  let html = "";
  if (response.body) {
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > MAX_BYTES) {
        throw new HttpClientError("BODY_TOO_LARGE", `HTML exceeds ${MAX_BYTES} bytes`);
      }
      html += decoder.decode(chunk, { stream: true });
    }
  }
  return html + decoder.decode();
}

export async function fetchHtml(url: string, timeoutMs = 10_000): Promise<string> {
  if (url !== PRACTICE_URL) {
    throw new HttpClientError("DESTINATION", "Only the first HTTPS laptop practice page is allowed");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError("Timeout must be a positive integer within Node's timer range");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { redirect: "manual", signal: controller.signal });
    return await readHtml(response);
  } catch (cause) {
    if (cause instanceof HttpClientError) throw cause;
    const timeout = controller.signal.aborted;
    const detail = cause instanceof Error ? cause.message : "unknown error";
    throw new HttpClientError(
      timeout ? "TIMEOUT" : "NETWORK",
      timeout ? `Request timed out after ${timeoutMs} ms` : `Network failure: ${detail}`,
      undefined, null, cause,
    );
  } finally {
    clearTimeout(timer);
    controller.abort(); // Release unread bodies on rejected responses.
  }
}
