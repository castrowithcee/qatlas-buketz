import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "./button";

/**
 * Around the columns of a board. It reaches to the edges of the page, so that a finger sees that
 * there is more beside it.
 */
export const LANES =
  "relative -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 py-1 md:-mx-6 md:scroll-px-6 md:px-6 lg:snap-none";

/** The id of the column in the page. */
export const laneId = (key: string) => `spalte-${key}`;

/** One column of a board: its heading, its cards and the way to further ones. */
export function BoardColumn({
  id,
  heading,
  drop,
  above,
  children,
  more,
}: {
  /** From laneId. */
  id: string;
  heading: ReactNode;
  /** Present while cards can be dropped here. */
  drop?: {
    list: string;
    /** Only the column is chosen, not a place in it. */
    whole: boolean;
  };
  /** Between the heading and the cards. */
  above?: ReactNode;
  /** The cards, each a list item. */
  children?: ReactNode;
  more?: { href: string; label: string; text: string } | null;
}) {
  const headingId = `${id}-name`;
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={headingId}
      className="bg-raise rounded-box flex w-[85%] max-w-80 shrink-0 snap-start flex-col gap-2 p-2 lg:w-72"
    >
      <h3
        id={headingId}
        className="min-h-target flex items-center px-1 font-semibold break-words"
      >
        {heading}
      </h3>
      {above}
      {/* Fills the column, so that a card can be dropped anywhere in it. */}
      <ul
        data-drag-list={drop?.list}
        data-drag-whole={drop?.whole || undefined}
        data-drag-more={drop && more ? true : undefined}
        className="empty:border-control empty:min-h-target rounded-box flex flex-1 flex-col gap-2 empty:border empty:border-dashed"
      >
        {children}
      </ul>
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
    </section>
  );
}
