import type { StatusCategory } from "@/lib/catalogs";

export type StatusMark = "open" | "active" | "review" | "done" | "discarded";

/**
 * The sign of a status. The catalog only knows open, done and discarded, so the stages of the open
 * ones follow their order: the first is open, the last of three or more is in review, the others
 * are in progress. Only active statuses make up the stages; an inactive one is in progress.
 */
export function statusMark(
  statuses: readonly {
    id: string;
    active?: boolean;
    category?: string | null;
  }[],
  id: string,
  category: StatusCategory,
): StatusMark {
  if (category !== "open") return category;
  const open = statuses.filter(
    (status) => status.category === "open" && status.active !== false,
  );
  const at = open.findIndex((status) => status.id === id);
  if (at === 0) return "open";
  return at >= 2 && at === open.length - 1 ? "review" : "active";
}

const SIGNS = {
  open: { tone: "text-faint", inner: null },
  active: { tone: "text-accent", inner: <circle cx="12" cy="12" r="1" /> },
  review: {
    tone: "text-notice",
    inner: <path d="M12 6a6 6 0 0 1 0 12z" fill="currentColor" />,
  },
  done: { tone: "text-positive", inner: <path d="m9 12 2 2 4-4" /> },
  discarded: { tone: "text-muted", inner: <path d="m15 9-6 6M9 9l6 6" /> },
} as const;

/** The sign alone, where the name stands elsewhere or is left out. */
export function StatusSign({
  mark,
  category,
  className = "size-4",
}: {
  mark: StatusMark;
  category?: StatusCategory;
  /** Its size. */
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`shrink-0 ${className} ${SIGNS[mark].tone}`}
      data-category={category}
      data-mark={mark}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10" />
      {SIGNS[mark].inner}
    </svg>
  );
}

/** Name and shape carry the status, colour only supports them. */
export function Status({
  name,
  category,
  mark = category,
}: {
  name: string;
  category: StatusCategory;
  /** From `statusMark`; needed to tell the open statuses apart. */
  mark?: StatusMark;
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-2">
      <StatusSign mark={mark} category={category} />
      <span className="min-w-0 break-words">{name}</span>
    </span>
  );
}
