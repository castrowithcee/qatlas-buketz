export type StatusCategory = "open" | "done" | "discarded";

export interface StatusOption {
  id: string;
  name: string;
  category: StatusCategory;
  /** Share of the ring that is filled while the status is open. */
  progress?: number;
}

/** The shape carries the status, colour only supports it. */
export function StatusMark({ status }: { status: StatusOption }) {
  const r = 6;
  const length = 2 * Math.PI * 3;
  return (
    <svg
      viewBox="0 0 16 16"
      className={`size-4 shrink-0 ${status.category === "done" ? "text-positive" : status.category === "open" ? "text-fg" : "text-muted"}`}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle
        cx="8"
        cy="8"
        r={r}
        fill={status.category === "done" ? "currentColor" : "none"}
      />
      {status.category === "done" && (
        <path d="m5.3 8.3 1.9 1.9 3.5-4" stroke="var(--surface)" />
      )}
      {status.category === "discarded" && <path d="m6 6 4 4M10 6l-4 4" />}
      {status.category === "open" && !!status.progress && (
        <circle
          cx="8"
          cy="8"
          r="3"
          strokeWidth="6"
          strokeLinecap="butt"
          strokeDasharray={`${length * status.progress} ${length}`}
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
}

export function Status({ status }: { status: StatusOption }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <StatusMark status={status} />
      {status.name}
    </span>
  );
}
