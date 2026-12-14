import React, { useId } from "react";

interface WaveProps {
  className?: string;
  /** Moves slowly while audio is being processed (stays still with reduced motion). */
  animated?: boolean;
}

// One period of the ribbon in the logo, repeated so the animated copy can slide by half its width.
const PERIOD = "C 10 2, 20 2, 30 12 S 50 22, 60 12";
const LINE = `M 0 12 ${PERIOD} S 80 2, 90 12 S 110 22, 120 12 S 140 2, 150 12 S 170 22, 180 12 S 200 2, 210 12 S 230 22, 240 12`;

/** The brand's wave: the sound that becomes text. Decorative, so hidden from screen readers. */
export const Wave: React.FC<WaveProps> = ({ className = "h-6 w-20", animated = false }) => {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 120 24" aria-hidden="true" focusable="false" className={`${className} overflow-hidden`}>
      <defs>
        <linearGradient id={`wave-${id}`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" className="[stop-color:theme(colors.brand.300)] dark:[stop-color:theme(colors.brand.400)]" />
          <stop offset="1" className="[stop-color:theme(colors.brand.700)] dark:[stop-color:theme(colors.brand.300)]" />
        </linearGradient>
      </defs>
      <g className={animated ? "animate-wave [transform-box:fill-box]" : undefined}>
        <path d={LINE} fill="none" stroke={`url(#wave-${id})`} strokeWidth="3.5" strokeLinecap="round" />
        <path
          d={LINE}
          fill="none"
          stroke={`url(#wave-${id})`}
          strokeWidth="1.5"
          strokeLinecap="round"
          opacity="0.45"
          transform="translate(0 3)"
        />
      </g>
    </svg>
  );
};
