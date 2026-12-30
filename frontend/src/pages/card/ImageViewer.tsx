import { useRef, useState, type CSSProperties } from "react";
import type { CatalogItem } from "../../api/types";
import { ProductArt, gameColor } from "../../components/ProductArt";
import { pictureOf } from "../../lib/image";
import styles from "./CardPage.module.css";

/** Large product image with a full-size view; the image is shown whole, never cropped. */
export function ImageViewer({ item, src, alt }: { item: CatalogItem; src: string | null | undefined; alt: string }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  const picture = pictureOf(item, 1000, src);

  if (!picture || failed) {
    return (
      <figure className={styles.gallery}>
        <div className={styles.stage} data-sealed={item.category === "SEALED" || undefined} style={{ "--game": gameColor(item.game) } as CSSProperties}>
          <span role="img" aria-label={`Illustration of ${alt}, not a photo`}>
            <ProductArt item={item} />
          </span>
        </div>
        <figcaption>PriceLens illustration. No product photo available.</figcaption>
      </figure>
    );
  }

  return (
    <figure className={styles.gallery}>
      <button type="button" className={styles.zoom} onClick={() => dialogRef.current?.showModal()} aria-label={`Enlarge image: ${alt}`}>
        <img src={picture.src} srcSet={picture.srcSet} sizes={picture.srcSet && "(max-width: 760px) 260px, 500px"} width={picture.width} height={picture.height} alt={alt} className={styles.mainImage} data-whole={picture.credit !== undefined || undefined} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
        {/* Nothing may cover the artist and copyright line of a credited picture. */}
        {!picture.credit && <span className={styles.zoomHint} aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16">
            <circle cx="7" cy="7" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <path d="M10.5 10.5L14 14M7 5v4M5 7h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </span>}
      </button>
      {picture.credit && <figcaption>{picture.credit}</figcaption>}
      <dialog
        ref={dialogRef}
        className={styles.lightbox}
        aria-label={alt}
        onClick={e => {
          if (e.target === e.currentTarget) dialogRef.current?.close();
        }}
      >
        <img src={picture.src} alt={alt} loading="lazy" style={picture.credit ? { borderRadius: "4.6% / 3.3%" } : undefined} referrerPolicy="no-referrer" />
        <button type="button" className={styles.lightboxClose} onClick={() => dialogRef.current?.close()}>
          Close<span className="visually-hidden"> image</span>
        </button>
      </dialog>
    </figure>
  );
}
