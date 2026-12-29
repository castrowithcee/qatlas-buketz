import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "./button";

/**
 * Around the columns of a board. It reaches to the edges of the page, so that a finger sees that
 * there is more beside it.
 */
export const LANES =
  "relative -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-2.5 overflow-x-auto px-4 py-1 md:-mx-6 md:scroll-px-6 md:gap-3.5 md:px-6 lg:snap-none";

/** The id of the column in the page. */
export const laneId = (key: string) => `spalte-${key}`;

/**
 * One column of a board: its heading, its cards and the way to further ones. The tinted area ends
 * with its content, while cards can be dropped on the whole height of the column.
 */
export function BoardColumn({
  id,
  sign,
  name,
  label,
  count,
  drop,
  above,
  list,
  children,
  more,
  footer,
  fluid = false,
}: {
  /** From laneId. */
  id: string;
  /** Before the name. */
  sign?: ReactNode;
  name: string;
  /** Stands in place of the name in the heading. */
  label?: ReactNode;
  count?: number;
  /** Present while cards can be dropped here. */
  drop?: {
    list: string;
    /** Only the column is chosen, not a place in it. */
    whole: boolean;
  };
  /** Between the heading and the cards. */
  above?: ReactNode;
  /** In place of `children`: a list that scrolls by itself and holds only the cards in sight. */
  list?: ReactNode;
  /** The cards, each a list item. */
  children?: ReactNode;
  more?: { href: string; label: string; text: string } | null;
  /** Below the cards. */
  footer?: ReactNode;
  /** As wide as the place it is given, where the columns do not scroll. */
  fluid?: boolean;
}) {
  const headingId = `${id}-name`;
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={headingId}
      className={`rounded-box flex flex-col ${fluid ? "min-w-0" : "w-[min(84vw,20rem)] shrink-0 snap-start md:w-72"}`}
    >
      <div
        data-drag-list={drop?.list}
        data-drag-whole={drop?.whole || undefined}
        data-drag-more={drop && more ? true : undefined}
        className="flex flex-1 flex-col"
      >
        <div className="bg-raise rounded-box flex flex-col gap-1.5 p-1.5">
          <h3
            id={headingId}
            className="flex min-h-9 min-w-0 items-center gap-2 px-2 font-semibold"
          >
            {sign}
            <span className="min-w-0 break-words">
              {label ?? name}
              {count !== undefined && (
                <>
                  {" "}
                  <span className="text-faint ml-0.5 font-normal tabular-nums">
                    {count}
                  </span>
                </>
              )}
            </span>
          </h3>
          {above}
          {list ?? (
            <ul className="flex min-h-2 flex-col gap-1.5">{children}</ul>
          )}
          {more && (
            <Link
              href={more.href}
              scroll={false}
              aria-label={more.label}
              className={`${buttonClass()} self-start`}
            >
              {more.text}
            </Link>
          )}
          {footer}
        </div>
      </div>
    </section>
  );
}
