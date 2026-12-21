import React from "react";

type IconProps = { className?: string };

const base = (className?: string) => ({
  className: className || "h-4 w-4",
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
});

export const IconLanguage: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M4 5h9M8.5 3v2M11 5c-.7 4-3.2 7.2-7 9M6 9c1.2 2 2.9 3.6 5 4.6" />
    <path d="M13 21l4-9 4 9M14.4 18h5.2" />
  </svg>
);

export const IconPlus: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconEditor: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M4 6h16M4 12h10M4 18h7" />
    <path d="M17 14l3 3-3 3" />
  </svg>
);

export const IconJobs: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <rect x="3" y="4" width="18" height="4" rx="1.5" />
    <rect x="3" y="10" width="18" height="4" rx="1.5" />
    <rect x="3" y="16" width="18" height="4" rx="1.5" />
  </svg>
);

export const IconSun: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </svg>
);

export const IconMoon: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
  </svg>
);

export const IconShield: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z" />
  </svg>
);

export const IconInfo: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5M12 8h.01" />
  </svg>
);

export const IconLogout: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" />
    <path d="M10 17l-5-5 5-5M5 12h11" />
  </svg>
);

export const IconChevronLeft: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M15 18l-6-6 6-6" />
  </svg>
);

export const IconChevronRight: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M9 18l6-6-6-6" />
  </svg>
);

export const IconChevronDown: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M6 9l6 6 6-6" />
  </svg>
);

export const IconPlay: React.FC<IconProps> = ({ className }) => (
  <svg className={className || "h-4 w-4"} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />
  </svg>
);

export const IconAudioFile: React.FC<IconProps> = ({ className }) => (
  <svg className={className || "h-4 w-4"} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M11 5 6 9H3v6h3l5 4V5z" />
    <path d="M15.5 8.5a5 5 0 0 1 0 7" />
    <path d="M18.5 5.5a9 9 0 0 1 0 13" />
  </svg>
);

export const IconVideoFile: React.FC<IconProps> = ({ className }) => (
  <svg className={className || "h-4 w-4"} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="2.5" y="6" width="13" height="12" rx="2" />
    <path d="m15.5 10.5 6-3.5v10l-6-3.5" />
  </svg>
);

export const IconPause: React.FC<IconProps> = ({ className }) => (
  <svg className={className || "h-4 w-4"} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <rect x="6" y="5" width="4" height="14" rx="1.2" />
    <rect x="14" y="5" width="4" height="14" rx="1.2" />
  </svg>
);

export const IconBack5: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M11 17l-5-5 5-5M18 17l-5-5 5-5" />
  </svg>
);

export const IconForward5: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M13 17l5-5-5-5M6 17l5-5-5-5" />
  </svg>
);

export const IconSearch: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.5-3.5" />
  </svg>
);

export const IconUsers: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <circle cx="9" cy="8" r="3.5" />
    <path d="M2.5 20c.6-3.4 3.2-5.5 6.5-5.5s5.9 2.1 6.5 5.5" />
    <path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c2 .7 3.2 2.5 3.5 5.2" />
  </svg>
);

export const IconChart: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
  </svg>
);

export const IconRefresh: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M20 11a8 8 0 0 0-14.9-3.5M4 4v4h4" />
    <path d="M4 13a8 8 0 0 0 14.9 3.5M20 20v-4h-4" />
  </svg>
);

export const IconX: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M18 6L6 18M6 6l12 12" />
  </svg>
);

export const IconStar: React.FC<IconProps & { filled?: boolean }> = ({ className, filled }) => (
  <svg {...base(className)} fill={filled ? "currentColor" : "none"}>
    <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />
  </svg>
);

export const IconBulb: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M9 18h6M10 21h4" />
    <path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1.1 2V16h5v-.2c.1-.8.5-1.5 1.1-2A6 6 0 0 0 12 3z" />
  </svg>
);

export const IconSparkles: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M12 4l1.6 4.4L18 10l-4.4 1.6L12 16l-1.6-4.4L6 10l4.4-1.6z" />
    <path d="M19 3v4M17 5h4M5 17v3M3.5 18.5h3" />
  </svg>
);

export const IconSpeaker: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M11 5L6 9H3v6h3l5 4z" />
    <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
  </svg>
);

export const IconEye: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

export const IconEyeOff: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-2.6 3.6M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.8 9.8 0 0 0 5.4-1.6" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" />
  </svg>
);

export const IconCopy: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <rect x="9" y="9" width="12" height="12" rx="2" />
    <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
  </svg>
);

export const IconCheck: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

export const IconAlert: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.5v5.5M12 16.5h.01" />
  </svg>
);

export const IconMenu: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </svg>
);

export const IconMore: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <circle cx="5" cy="12" r="1" />
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
  </svg>
);

export const IconKeyboard: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <rect x="2.5" y="6" width="19" height="12" rx="2" />
    <path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7.5 14h9" />
  </svg>
);

export const IconFlag: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M5 21V4M5 4h11l-2 4 2 4H5" />
  </svg>
);

export const IconArrowUp: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </svg>
);

export const IconArrowDown: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M12 5v14M6 13l6 6 6-6" />
  </svg>
);

export const IconUpload: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3" />
  </svg>
);

export const IconPencil: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M4 20h4L19 9a2.8 2.8 0 00-4-4L4 16v4zM13.5 6.5l4 4" />
  </svg>
);

export const IconUndo: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 010 11H11" />
  </svg>
);

export const IconTrash: React.FC<IconProps> = ({ className }) => (
  <svg {...base(className)}>
    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V4h6v3" />
  </svg>
);
