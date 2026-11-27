import type { ReactNode, SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function make(paths: string[], extra?: (p: IconProps) => ReactNode) {
  return function Icon({ size = 16, ...props }: IconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        {...props}
      >
        {paths.map((d) => (
          <path key={d} d={d} />
        ))}
        {extra?.(props)}
      </svg>
    );
  };
}

export const IconOverview = make(["M4 4h6v7H4z", "M14 4h6v4h-6z", "M14 12h6v8h-6z", "M4 15h6v5H4z"]);
export const IconOrg = make([
  "M3 21h18",
  "M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16",
  "M15 9h4a2 2 0 0 1 2 2v10",
  "M9 7h2",
  "M9 11h2",
  "M9 15h2",
]);
export const IconSource = make(
  ["M16.2 7.8a6 6 0 0 1 0 8.4", "M7.8 16.2a6 6 0 0 1 0-8.4", "M19 5a10 10 0 0 1 0 14", "M5 19A10 10 0 0 1 5 5"],
  () => <circle cx="12" cy="12" r="2" />,
);
export const IconSink = make(["M6 7v1a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7", "M12 11v6"], () => (
  <>
    <circle cx="6" cy="5" r="2" />
    <circle cx="18" cy="5" r="2" />
    <circle cx="12" cy="19" r="2" />
  </>
));
export const IconActivity = make(["M3 12h4l3-8 4 16 3-8h4"]);
export const IconPlus = make(["M12 5v14", "M5 12h14"]);
export const IconTrash = make(["M4 7h16", "M10 11v6", "M14 11v6", "M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12", "M9 7V4h6v3"]);
export const IconSync = make(["M20 11a8 8 0 0 0-14.9-3.9", "M4 4v4h4", "M4 13a8 8 0 0 0 14.9 3.9", "M20 20v-4h-4"]);
export const IconKey = make(["M10.5 12.5 20 3", "M17 6l2.5 2.5", "M14.5 8.5l2 2"], () => <circle cx="7.5" cy="15.5" r="4" />);
export const IconCopy = make(["M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"], () => (
  <rect x="9" y="9" width="12" height="12" rx="2" />
));
export const IconCheck = make(["M5 12.5l4.5 4.5L19 7"]);
export const IconEye = make(["M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"], () => <circle cx="12" cy="12" r="3" />);
export const IconEyeOff = make([
  "M3 3l18 18",
  "M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.1 4.1",
  "M6.6 6.6A17.4 17.4 0 0 0 2 12s3.6 7 10 7a10.6 10.6 0 0 0 5.4-1.4",
  "M9.9 9.9a3 3 0 0 0 4.2 4.2",
]);
export const IconExternal = make(["M14 4h6v6", "M20 4l-9 9", "M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"]);
export const IconChevronRight = make(["M9 6l6 6-6 6"]);
export const IconChevronDown = make(["M6 9l6 6 6-6"]);
export const IconTag = make(["M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"], () => <circle cx="7.5" cy="7.5" r="1.5" />);
export const IconCommit = make(["M3 12h6", "M15 12h6"], () => <circle cx="12" cy="12" r="3" />);
export const IconLink = make([
  "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1",
  "M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
]);
export const IconX = make(["M6 6l12 12", "M18 6L6 18"]);
export const IconArrowRight = make(["M5 12h14", "M13 6l6 6-6 6"]);
export const IconAlert = make([
  "M12 9v4",
  "M12 17h.01",
  "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
]);
export const IconPencil = make(["M4 20h4L19 9l-4-4L4 16z", "M13.5 6.5l4 4"]);
export const IconZap = make(["M13 2 4 14h7l-1 8 9-12h-7z"]);
export const IconSearch = make(["M20 20l-3.5-3.5"], () => <circle cx="11" cy="11" r="7" />);
export const IconLock = make(["M8 11V7a4 4 0 0 1 8 0v4"], () => <rect x="5" y="11" width="14" height="10" rx="2" />);
export const IconUser = make(["M4 21a8 8 0 0 1 16 0"], () => <circle cx="12" cy="8" r="4" />);
export const IconPing = make(["M12 3v3", "M12 18v3", "M3 12h3", "M18 12h3"], () => <circle cx="12" cy="12" r="4" />);
export const IconRetry = make(["M4 12a8 8 0 1 0 2.4-5.7", "M4 4v5h5"]);
export const IconMenu = make(["M4 7h16", "M4 12h16", "M4 17h16"]);
export const IconSun = make(
  ["M12 2.5v2", "M12 19.5v2", "M4.6 4.6 6 6", "M18 18l1.4 1.4", "M2.5 12h2", "M19.5 12h2", "M4.6 19.4 6 18", "M18 6l1.4-1.4"],
  () => <circle cx="12" cy="12" r="4" />,
);
export const IconMoon = make(["M20 14.2A8.2 8.2 0 1 1 9.8 4a6.6 6.6 0 0 0 10.2 10.2z"]);
export const IconMonitor = make(["M8.5 20.5h7", "M12 16.5v4"], () => <rect x="3" y="4" width="18" height="12.5" rx="2" />);

/** Brand mark: one upstream node fanning out to two downstream nodes. */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="0.5" y="0.5" width="23" height="23" rx="6" fill="var(--accent)" />
      <g fill="none" stroke="var(--accent-fg)" strokeWidth="1.8" strokeLinecap="round">
        <path d="M8 8.5c0 4 8 3 8 7" />
        <path d="M8 8.5v7" />
      </g>
      <g fill="var(--accent-fg)">
        <circle cx="8" cy="7" r="2.2" />
        <circle cx="8" cy="17" r="1.8" />
        <circle cx="16" cy="17" r="1.8" />
      </g>
    </svg>
  );
}
