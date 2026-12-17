import { useState } from "react";
import { Layers } from "lucide-react";

interface CardImageProps {
  src: string | null | undefined;
  alt: string;
  gameLabel?: string;
  className?: string;
}

export function CardImage({ src, alt, gameLabel, className = "" }: CardImageProps) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center rounded-lg border border-slate-200 bg-slate-100 text-slate-400 ${className}`}
        role="img"
        aria-label={alt}
      >
        <Layers className="h-8 w-8 stroke-[1.5]" aria-hidden="true" />
        {gameLabel ? (
          <span className="mt-2 px-2 text-center text-[11px] font-medium uppercase tracking-wider text-slate-500">
            {gameLabel}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={`rounded-lg border border-slate-200 bg-white object-contain ${className}`}
    />
  );
}
