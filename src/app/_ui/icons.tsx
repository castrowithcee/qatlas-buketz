const PATHS = {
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
