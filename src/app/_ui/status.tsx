import type { CSSProperties } from "react";
import {
  statusMark,
  type Color,
  type StatusCategory,
  type StatusMark,
} from "@/lib/catalogs/rules";

export { statusMark, type StatusMark };

/** What a status looks like, beside its name. */
export type StatusLook = {
  category: StatusCategory;
  mark: StatusMark;
  color?: Color;
};

/** The look of a status of the catalog; undefined for one that is not in it. */
export function statusLook(
  statuses: readonly {
    id: string;
    active?: boolean;
    category?: StatusCategory;
    color?: Color;
  }[],
  id: string,
): StatusLook | undefined {
  const status = statuses.find((one) => one.id === id);
  if (!status?.category) return undefined;
  return {
    category: status.category,
    mark: statusMark(statuses, id, status.category),
    color: status.color,
  };
}

/** The text colour of the theme for a colour of the palette: readable on its own tint. */
export const statusInk = (color: Color) => `var(--ink-${color})`;

const SIGNS = {
  open: { tone: "text-faint", color: "gray", inner: null },
  active: {
    tone: "text-accent",
    color: "blue",
    inner: <circle cx="12" cy="12" r="1" />,
  },
  review: {
    tone: "text-notice",
    color: "orange",
    inner: <path d="M12 6a6 6 0 0 1 0 12z" fill="currentColor" />,
  },
  done: {
    tone: "text-positive",
    color: "green",
    inner: <path d="m9 12 2 2 4-4" />,
  },
  discarded: {
    tone: "text-muted",
    color: "gray",
    inner: <path d="m15 9-6 6M9 9l6 6" />,
  },
} as const;

/** The sign alone, where the name stands elsewhere or is left out. */
export function StatusSign({
  mark,
  color,
  category,
  className = "size-4",
}: {
  mark: StatusMark;
  /** Of the status; without it the sign has the tone of its stage. */
  color?: Color;
  category?: StatusCategory;
  /** Its size. */
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`shrink-0 ${className} ${color ? "" : SIGNS[mark].tone}`}
      style={color && { color: statusInk(color) }}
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

/**
 * The label of a status: its sign and name in its colour, on a tint of it. Name and shape carry the
 * status, colour only supports them. It brings its own ground, so hover and selection leave it be.
 */
export function Status({
  name,
  category,
  mark = category,
  color = SIGNS[mark].color,
}: {
  name: string;
  category: StatusCategory;
  /** From `statusMark`; needed to tell the open statuses apart. */
  mark?: StatusMark;
  color?: Color;
}) {
  return (
    <span
      className="inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-[0.4375rem] bg-[color-mix(in_srgb,var(--status)_14%,var(--surface))] pr-[0.5625rem] pl-[0.4375rem] align-middle text-[0.8125rem] leading-5 font-[550] text-(--status)"
      style={{ "--status": statusInk(color) } as CSSProperties}
    >
      <StatusSign mark={mark} category={category} color={color} />
      <span className="min-w-0 break-words">{name}</span>
    </span>
  );
}
