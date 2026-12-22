import type { StatusCategory } from "@/lib/catalogs";

const TONE = {
  open: "text-fg",
  done: "text-positive",
  discarded: "text-muted",
} as const;

/** Name and shape carry the status, colour only supports them. */
export function Status({
  name,
  category,
}: {
  name: string;
  category: StatusCategory;
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-2">
      <svg
        viewBox="0 0 16 16"
        className={`size-4 shrink-0 ${TONE[category]}`}
        data-category={category}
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
          r="6"
          fill={category === "done" ? "currentColor" : "none"}
        />
        {category === "done" && (
          <path d="m5.3 8.3 1.9 1.9 3.5-4" stroke="var(--bg)" />
        )}
        {category === "discarded" && <path d="m6 6 4 4M10 6l-4 4" />}
      </svg>
      <span className="min-w-0 break-words">{name}</span>
    </span>
  );
}
