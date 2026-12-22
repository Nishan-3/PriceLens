import { closeSync, fchmodSync, fstatSync, openSync, renameSync, writeSync } from "node:fs";

/** Query parameters whose values are safe and useful in an operator log. Every other value is redacted. */
const LOGGED_QUERY_PARAMS = new Set(["limit", "page"]);

/**
 * A URL as written to the request log: no credentials, no fragment, and every query value replaced
 * by "REDACTED" except the pagination parameters `limit` and `page`. Cursors, tokens, signatures and
 * session parameters therefore never reach the log. Unparseable input is not echoed.
 */
export function redactUrlForLog(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "[unparseable-url]";
  }
  url.username = "";
  url.password = "";
  url.hash = "";
  const kept = new URLSearchParams();
  for (const [name, value] of url.searchParams) {
    kept.append(name, LOGGED_QUERY_PARAMS.has(name.toLowerCase()) ? value : "REDACTED");
  }
  url.search = kept.toString();
  return url.href;
}

/**
 * Append-only JSONL file with bounded size: when the next line would push the file past `maxBytes`,
 * the file is renamed to `<path>.1` (replacing any older one) and a new file is started. Disk use is
 * therefore at most about 2 × maxBytes. Files are created with mode 0600. A write failure disables
 * the log (reported once through `onError`); it never throws into the caller.
 */
export class RotatingJsonlLog {
  private fd: number | null = null;
  private size = 0;

  constructor(
    readonly path: string,
    readonly maxBytes: number,
    private readonly onError: (error: Error) => void = () => {},
  ) {
    if (!Number.isInteger(maxBytes) || maxBytes < 1024) throw new RangeError("maxBytes must be an integer of at least 1024");
    this.open();
  }

  get enabled(): boolean {
    return this.fd !== null;
  }

  private open(): void {
    try {
      this.fd = openSync(this.path, "a", 0o600);
      fchmodSync(this.fd, 0o600);
      this.size = fstatSync(this.fd).size;
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown): void {
    if (this.fd !== null) {
      try { closeSync(this.fd); } catch { /* already failing */ }
    }
    this.fd = null;
    this.onError(error instanceof Error ? error : new Error(String(error)));
  }

  write(record: unknown): void {
    if (this.fd === null) return;
    const line = Buffer.from(JSON.stringify(record) + "\n", "utf8");
    try {
      if (this.size > 0 && this.size + line.length > this.maxBytes) {
        closeSync(this.fd);
        this.fd = null;
        renameSync(this.path, `${this.path}.1`);
        this.open();
        if (this.fd === null) return;
      }
      writeSync(this.fd, line);
      this.size += line.length;
    } catch (error) {
      this.fail(error);
    }
  }

  close(): void {
    if (this.fd === null) return;
    try { closeSync(this.fd); } catch { /* closing anyway */ }
    this.fd = null;
  }
}
