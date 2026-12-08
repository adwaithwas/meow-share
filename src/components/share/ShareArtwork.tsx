import { useState } from "react";
import { Music } from "lucide-react";

/**
 * Deterministic gradient artwork derived from a name (no third-party image
 * requests). Used for the share header and player tiles — the data model has
 * no embedded cover art, so missing artwork always falls back here.
 */
const PALETTES: ReadonlyArray<readonly [string, string]> = [
  ["#7c3aed", "#db2777"],
  ["#2563eb", "#0891b2"],
  ["#059669", "#65a30d"],
  ["#d97706", "#dc2626"],
  ["#db2777", "#f59e0b"],
  ["#4f46e5", "#9333ea"],
  ["#0e7490", "#4338ca"],
  ["#b91c1c", "#ea580c"],
];

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function artworkGradient(seed: string): string {
  const [a, b] = PALETTES[hashSeed(seed) % PALETTES.length];
  return `linear-gradient(135deg, ${a} 0%, ${b} 100%)`;
}

export function ShareArtwork({
  seed,
  className = "",
  iconSize = "size-10",
}: {
  seed: string;
  className?: string;
  iconSize?: string;
}) {
  return (
    <span
      className={`relative flex items-center justify-center overflow-hidden ${className}`}
      style={{ backgroundImage: artworkGradient(seed) }}
      aria-hidden
    >
      <span
        className="absolute inset-0 bg-black/20"
        style={{
          backgroundImage:
            "radial-gradient(circle at 30% 20%, rgba(255,255,255,0.25), transparent 55%)",
        }}
      />
      <Music className={`relative ${iconSize} text-white/90 drop-shadow`} />
    </span>
  );
}

/**
 * Uploaded cover art with the deterministic gradient as fallback: no URL,
 * a failed load, or a removed artwork all land on the same default tile.
 */
export function ArtworkImage({
  url,
  seed,
  className = "",
  iconSize = "size-10",
}: {
  url?: string | null;
  seed: string;
  className?: string;
  iconSize?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = url && url !== failedSrc ? url : null;
  if (!src) {
    return (
      <ShareArtwork seed={seed} className={className} iconSize={iconSize} />
    );
  }
  return (
    <img
      src={src}
      alt=""
      className={`object-cover ${className}`}
      onError={() => setFailedSrc(src)}
    />
  );
}
