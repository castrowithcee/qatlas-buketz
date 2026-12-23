const PATHS = {
  alignCenter: "M2.5 3.5h11M4.5 8h7M3.5 12.5h9",
  alignLeft: "M2.5 3.5h11M2.5 8h7M2.5 12.5h9",
  alignRight: "M2.5 3.5h11M6.5 8h7M4.5 12.5h9",
  redo: "M13 6H6a3.5 3.5 0 0 0 0 7h4M10 3l3 3-3 3",
  around: "M2.5 2.5h11v11h-11zM5.5 5.5h5v5h-5z",
  back: "M13 8H3M7 4 3 8l4 4",
  bold: "M5 3h4a2.4 2.4 0 0 1 0 4.8H5zM5 7.8h4.8a2.6 2.6 0 0 1 0 5.2H5z",
  bullets: "M6 4h7.5M6 8h7.5M6 12h7.5M3 4h.01M3 8h.01M3 12h.01",
  callout: "M2.5 3h11v10h-11zM5 3v10M7.5 6.5h3.5M7.5 9.5h2.5",
  code: "m5.5 4.5-3.5 3.5 3.5 3.5M10.5 4.5 14 8l-3.5 3.5",
  color: "M4 11 8 2.5 12 11M5.4 8h5.2M3 14h10",
  columns: "M2.5 3h11v10h-11zM8 3v10",
  convert: "M3 6a5 5 0 0 1 9-1.5M12.5 2v3h-3M13 10a5 5 0 0 1-9 1.5M3.5 14v-3h3",
  copy: "M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3",
  details: "m2.5 3.5 2.5 2-2.5 2M7.5 5.5h6M7.5 9h6M7.5 12.5h4",
  divider: "M2 8h12M4 4h8M4 12h8",
  down: "M8 3v10M4 9l4 4 4-4",
  heading: "M4 3v10M12 3v10M4 8h8",
  highlight: "m9.5 2.5 4 4-6 6H4.5l-1-1V9.5zM2.5 14.5h11",
  italic: "M6.5 3H12M4 13h5.5M9.5 3l-3 10",
  link: "M6.5 9.5a2.8 2.8 0 0 0 4 0l2.3-2.3a2.8 2.8 0 0 0-4-4L8 4M9.5 6.5a2.8 2.8 0 0 0-4 0L3.2 8.8a2.8 2.8 0 0 0 4 4L8 12",
  numbers: "M7 4h6.5M7 8h6.5M7 12h6.5M2.5 3.2 3.5 2.5v3M2.3 9.8h2L2.5 13h2",
  quote: "M3 3.5v9M6 5h7.5M6 8h7.5M6 11h4.5",
  strike:
    "M2.5 8h11M11 5c-.4-1.4-1.6-2-3-2-1.7 0-3 .8-3 2.3M5 11c.4 1.4 1.6 2 3 2 1.7 0 3-.8 3-2.3",
  table: "M2.5 3h11v10h-11zM2.5 6.5h11M2.5 9.8h11M7 3v10",
  tasks: "m2.5 4 1.2 1.2L6 3M8.5 4.2h5M2.5 11l1.2 1.2L6 10M8.5 11.2h5",
  text: "M3 4V3h10v1M8 3v10M6.5 13h3",
  trash: "M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.8v4M9.2 6.8v4",
  underline: "M4.5 2.5V7a3.5 3.5 0 0 0 7 0V2.5M3.5 13.5h9",
  undo: "M3 6h7a3.5 3.5 0 0 1 0 7H6M6 3 3 6l3 3",
  up: "M8 13V3M4 7l4-4 4 4",
  account:
    "M8 8a2.8 2.8 0 1 0 0-5.6A2.8 2.8 0 0 0 8 8zM2.8 14c.6-2.6 2.6-4 5.2-4s4.6 1.4 5.2 4",
  actions: "M8 3.5v.01M8 8v.01M8 12.5v.01",
  agent:
    "M4 7h8v5.5H4zM8 7V4M8 3.2v.1M6.3 9.5v.8M9.7 9.5v.8M2.2 9v1.8M13.8 9v1.8",
  bell: "M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3zM6.5 14a1.6 1.6 0 0 0 3 0",
  check: "m3.5 8.5 3 3 6-7",
  chevron: "m4 6 4 4 4-4",
  clock: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 5v3l2 1.5",
  close: "m4 4 8 8M12 4l-8 8",
  drag: "M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01",
  download: "M8 2.5v8M4.8 7.5 8 10.7l3.2-3.2M3 13.5h10",
  edit: "M10.8 2.7 13.3 5.2 5.3 13.2l-3.1.6.6-3.1zM9.2 4.3l2.5 2.5",
  file: "M4 1.8h5l3 3v9.4H4zM9 1.8v3h3",
  filter: "M2.5 4h11M4.5 8h7M6.5 12h3",
  plus: "M8 3v10M3 8h10",
  projects: "M2 4.5h4l1.5 1.5H14v6.5H2z",
  knowledge:
    "M8 4C6.5 3 4.5 2.8 2.5 3.2v9.3c2-.4 4-.2 5.5.8 1.5-1 3.5-1.2 5.5-.8V3.2C11.5 2.8 9.5 3 8 4zM8 4v9.3",
  milestone: "M8 2 14 8 8 14 2 8z",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  lock: "M4 7h8v6.5H4zM5.5 7V5a2.5 2.5 0 0 1 5 0v2",
  move: "M5 13V3M2.5 5.5 5 3l2.5 2.5M11 3v10M8.5 10.5 11 13l2.5-2.5",
  save: "M8 2.5v7M5 6.5l3 3 3-3M3 13h10",
  upload: "M8 10.5v-8M4.8 5.5 8 2.3l3.2 3.2M3 13.5h10",
  users:
    "M6 7.5a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6zM1.8 13.2c.5-2.2 2.1-3.4 4.2-3.4s3.7 1.2 4.2 3.4M10.5 3.2a2.3 2.3 0 0 1 0 4.2M11.8 10c1.3.5 2.1 1.6 2.4 3.2",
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
      strokeWidth={/^(actions|more|drag)$/.test(name) ? 2.2 : 1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
