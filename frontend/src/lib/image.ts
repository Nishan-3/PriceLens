import { safeHttpUrl } from "./format";

/**
 * Store artwork at the size it is shown. Shopify's image servers resize with `width`, which turns
 * multi-megabyte scans into small files; other hosts are used as they are.
 */
export function sizedImageUrl(src: string | null | undefined, width: number): string | null {
  const url = safeHttpUrl(src);
  if (!url) return null;
  const u = new URL(url);
  if (u.hostname !== "cdn.shopify.com" && !u.pathname.startsWith("/cdn/shop/")) return url;
  u.searchParams.set("width", String(width));
  return u.href;
}
