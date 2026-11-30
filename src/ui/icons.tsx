import type { ReactNode } from 'react';

/** 内联 SVG 图标集（避免字体依赖，保证离线可用） */
type P = { size?: number; className?: string };
const svg = (d: ReactNode, viewBox = '0 0 24 24') =>
  function Icon({ size = 16, className }: P) {
    return (
      <svg
        width={size}
        height={size}
        viewBox={viewBox}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.7}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden
      >
        {d}
      </svg>
    );
  };

export const IconHole = svg(
  <>
    <ellipse cx="12" cy="5.5" rx="7" ry="3" />
    <path d="M5 5.5v6c0 1.66 3.13 3 7 3s7-1.34 7-3v-6" />
    <path d="M5 11.5v6c0 1.66 3.13 3 7 3s7-1.34 7-3v-6" />
  </>,
);
export const IconPhoto = svg(
  <>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="8.5" cy="9" r="1.5" />
    <path d="M3 16l5-4 4 3 4-4 5 5" />
  </>,
);
export const IconStack = svg(
  <>
    <path d="M4 5v14M9 5v14M14 5v14M19 5v14" />
    <path d="M2 12h20" strokeWidth={1} opacity="0.4" />
  </>,
);
export const IconCube = svg(
  <>
    <path d="M12 2.6l8 4.5v9.8l-8 4.5-8-4.5V7.1z" />
    <path d="M4 7.1l8 4.5 8-4.5M12 11.6v9.8" />
  </>,
);
export const IconFracture = svg(
  <>
    <path d="M3 17c3-5 6-3 9-8s5-3 9-1" />
    <path d="M3 7c2 2 4 2 6 1" opacity="0.5" />
    <path d="M15 20c1-2 3-3 6-2" opacity="0.5" />
  </>,
);
export const IconChart = svg(
  <>
    <path d="M4 4v16h16" />
    <rect x="7" y="10" width="3" height="7" />
    <rect x="12" y="6" width="3" height="11" />
    <rect x="17" y="12" width="3" height="5" />
  </>,
);
export const IconPlay = svg(<path d="M7 4.5l12 7.5-12 7.5z" />);
export const IconDownload = svg(
  <>
    <path d="M12 3v12" />
    <path d="M7 11l5 5 5-5" />
    <path d="M4 20h16" />
  </>,
);
export const IconUpload = svg(
  <>
    <path d="M12 16V4" />
    <path d="M7 9l5-5 5 5" />
    <path d="M4 20h16" />
  </>,
);
export const IconSettings = svg(
  <>
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" />
  </>,
);
export const IconRefresh = svg(
  <>
    <path d="M20 11a8 8 0 10-2.3 5.7" />
    <path d="M20 5v6h-6" />
  </>,
);
export const IconZoomIn = svg(
  <>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="M20 20l-4.8-4.8M10.5 7.5v6M7.5 10.5h6" />
  </>,
);
export const IconZoomOut = svg(
  <>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="M20 20l-4.8-4.8M7.5 10.5h6" />
  </>,
);
export const IconLayers = svg(
  <>
    <path d="M12 3l9 5-9 5-9-5z" />
    <path d="M3 13l9 5 9-5" />
  </>,
);
export const IconCheck = svg(<path d="M4 12.5l5 5L20 6.5" />);
export const IconWarn = svg(
  <>
    <path d="M12 3l9.5 17h-19z" />
    <path d="M12 9v5M12 17h.01" />
  </>,
);
export const IconTrash = svg(
  <>
    <path d="M4 6h16M9 6V4h6v2M6 6l1 15h10l1-15" />
  </>,
);
export const IconPlus = svg(<path d="M12 5v14M5 12h14" />);
export const IconTarget = svg(
  <>
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="2.5" />
    <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
  </>,
);
export const IconRuler = svg(
  <>
    <rect x="2.5" y="8" width="19" height="8" rx="1.5" transform="rotate(-20 12 12)" />
    <path d="M8 9.5v3M12 8.5v3M16 7.5v3" transform="rotate(-20 12 12)" />
  </>,
);
export const IconGauge = svg(
  <>
    <path d="M4 18a8 8 0 1116 0" />
    <path d="M12 18l4-6" />
  </>,
);
export const IconChevron = svg(<path d="M9 6l6 6-6 6" />);
export const IconCrosshair = svg(
  <>
    <path d="M12 3v5M12 16v5M3 12h5M16 12h5" />
    <circle cx="12" cy="12" r="2" />
  </>,
);
