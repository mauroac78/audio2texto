import React from "react";
import logoDark from "../assets/brand/logo-dark.webp";
import logoLight from "../assets/brand/logo-light.webp";
import markDark from "../assets/brand/mark-dark.webp";
import markLight from "../assets/brand/mark-light.webp";

// Generated from web/pic/logo_claro.png and logo_oscuro.png (trimmed, symbol split from the wordmark)

interface BrandLogoProps {
  /** Symbol only (collapsed sidebar). */
  compact?: boolean;
  size?: "sm" | "lg";
}

const FULL_HEIGHT = { sm: "h-[34px]", lg: "h-14" };
const MARK_SIZE = { sm: "h-10 w-10", lg: "h-14 w-14" };

/**
 * One image per theme; Tailwind's `dark:` variant shows the right one.
 * Only the light image carries the alt text so screen readers announce the logo once.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({ compact = false, size = "sm" }) => {
  const [light, dark, cls, alt] = compact
    ? [markLight, markDark, MARK_SIZE[size], "Audio2text"]
    : [logoLight, logoDark, `${FULL_HEIGHT[size]} w-auto max-w-full`, "Audio2text — Transcripción inteligente"];
  return (
    <span className="flex min-w-0 shrink-0 items-center">
      <img src={light} alt={alt} className={`${cls} object-contain dark:hidden`} draggable={false} />
      <img src={dark} alt="" aria-hidden="true" className={`${cls} hidden object-contain dark:block`} draggable={false} />
    </span>
  );
};
