import React, { useId } from "react";

interface BrandLogoProps {
  compact?: boolean;
  subtitle?: string | null;
}

export const BrandMark: React.FC<{ size?: number }> = ({ size = 36 }) => {
  const gradientId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      role="img"
      aria-label="Audio2text"
      className="shrink-0"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="36" y2="36" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#4F46E5" />
          <stop offset="1" stopColor="#7C3AED" />
        </linearGradient>
      </defs>
      <rect width="36" height="36" rx="9" fill={`url(#${gradientId})`} />
      {/* Sound wave bars */}
      <rect x="7" y="14" width="2.6" height="8" rx="1.3" fill="#FFFFFF" />
      <rect x="11.2" y="10" width="2.6" height="16" rx="1.3" fill="#FFFFFF" />
      <rect x="15.4" y="13" width="2.6" height="10" rx="1.3" fill="#FFFFFF" opacity="0.9" />
      {/* Text lines */}
      <rect x="20.5" y="13.5" width="9" height="2.6" rx="1.3" fill="#FFFFFF" opacity="0.95" />
      <rect x="20.5" y="19.9" width="6" height="2.6" rx="1.3" fill="#FFFFFF" opacity="0.75" />
    </svg>
  );
};

export const BrandLogo: React.FC<BrandLogoProps> = ({ compact = false, subtitle = null }) => {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <BrandMark />
      {!compact && (
        <div className="min-w-0 leading-tight">
          <p className="truncate text-[15px] font-bold tracking-tight text-slate-900 dark:text-white">
            Audio2text
          </p>
          {subtitle && (
            <p className="truncate text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {subtitle}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
