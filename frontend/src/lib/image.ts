import type { CatalogItem } from "../api/types";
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

export interface Picture {
  src: string;
  srcSet?: string;
  width?: number;
  height?: number;
  /** Set for pictures whose terms ask for a credit and forbid covering or cropping them. */
  credit?: string;
}

/** The picture to show for an item: from a permitted source if there is one, else the store's own at the given width. */
export function pictureOf(item: CatalogItem, width: number, own: string | null | undefined = item.imageUrl): Picture | null {
  const sizes = item.image?.sizes.filter(s => safeHttpUrl(s.url)) ?? [];
  if (sizes.length) {
    const fit = sizes.find(s => s.width >= width) ?? sizes[sizes.length - 1]!;
    return { src: fit.url, srcSet: sizes.map(s => `${s.url} ${s.width}w`).join(", "), width: fit.width, height: fit.height, credit: item.image!.credit };
  }
  const src = sizedImageUrl(own, width);
  return src ? { src } : null;
}
