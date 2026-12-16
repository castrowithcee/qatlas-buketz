const PATHS = {
  agent:
    "M4 7h8v5.5H4zM8 7V4M8 3.2v.1M6.3 9.5v.8M9.7 9.5v.8M2.2 9v1.8M13.8 9v1.8",
  arrowDown: "M8 3v10M4 9l4 4 4-4",
  arrowUp: "M8 13V3M4 7l4-4 4 4",
  back: "M10 3 5 8l5 5",
  check: "m3.5 8.5 3 3 6-7",
  chevron: "m4 6 4 4 4-4",
  close: "m4 4 8 8M12 4l-8 8",
  columns: "M2.5 3h11v10h-11zM6.2 3v10M9.8 3v10",
  document: "M4 2h5l3 3v9H4zM9 2v3h3M6 8h4M6 10.5h4",
  edit: "M3 13l.6-2.6L10.8 3.2l2 2L5.6 12.4z",
  fields: "M2.5 4h3M8 4h5.5M2.5 8h3M8 8h5.5M2.5 12h3M8 12h5.5",
  filter: "M2.5 4h11M4.5 8h7M6.5 12h3",
  link: "M7 9.5 9.5 7M6.5 5.5 8 4a2.8 2.8 0 0 1 4 4l-1.5 1.5M9.5 10.5 8 12a2.8 2.8 0 0 1-4-4l1.5-1.5",
  lock: "M4 7.5h8V13H4zM5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2",
  milestone: "M8 2.5 13.5 8 8 13.5 2.5 8z",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  move: "M2.5 8h11M10 4.5 13.5 8 10 11.5",
  plus: "M8 3v10M3 8h10",
  retry: "M13 8a5 5 0 1 1-1.5-3.5M13 2.5V5h-2.5",
  save: "M8 2.5v7M5 6.5l3 3 3-3M3 13h10",
  tasks: "m2.5 4.5 1 1 2-2M8 4.5h5.5M2.5 11l1 1 2-2M8 11h5.5",
  waiting: "M8 4.5V8l2.5 1.5M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11",
  warning: "M8 2.5 14 13H2zM8 6.5v3M8 11.2v.1",
} as const;

export type IconName = keyof typeof PATHS;

/** Decorative: the text beside it, or the aria-label of the control, carries the meaning. */
export function Icon({
  name,
  className = "size-4",
}: {
  name: IconName;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" ? 2.2 : 1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
