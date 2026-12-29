import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { ShortId } from "../short-id";
import { buttonClass } from "../button";
import { Icon, type IconName } from "../icons";
import { HistoryBack } from "./history-link";
import { HistoryList } from "./history-list";
import { HistoryPanes } from "./history-panes";
import {
  FILTERS,
  filterOf,
  historyHref,
  type HistoryFilter,
  type HistoryKind,
  type Query,
  type Sides,
} from "./items";
import { VersionChoice } from "./version-choice";

/** What the comparison shows: what differs, or one of its two sides. */
export type CompareView = "changes" | "from" | "to";
const VIEWS: { view: CompareView; value: string | null; label: string }[] = [
  { view: "changes", value: null, label: "Änderungen" },
  { view: "from", value: "vorher", label: "Ältere lesen" },
  { view: "to", value: "inhalt", label: "Neuere lesen" },
];

export const viewOf = ({ ansicht }: Query, { from }: Sides): CompareView =>
  from === undefined
    ? "to"
    : (VIEWS.find(({ value }) => value === ansicht)?.view ?? "changes");

const marked =
  "aria-[current]:bg-bg aria-[current]:text-fg aria-[current]:ring-control aria-[current]:font-semibold aria-[current]:ring-1";

/** Links of which one is chosen, side by side. */
function Choice({
  label,
  items,
}: {
  label: string;
  items: { label: string; href: string; isCurrent: boolean }[];
}) {
  return (
    <nav
      aria-label={label}
      className="bg-raise rounded-box flex max-w-max flex-wrap gap-0.5 self-start p-0.5"
    >
      {items.map(({ label, href, isCurrent }) => (
        <Link
          key={label}
          replace
          scroll={false}
          prefetch={false}
          href={href}
          aria-current={isCurrent ? "true" : undefined}
          className={`text-muted hover:text-fg rounded-control min-h-target flex flex-1 items-center justify-center px-2.5 text-[0.8125rem] whitespace-nowrap ${marked}`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

/** Says that some of the history is from another place, and neither who nor when nor how much. */
export const HiddenPast = () => (
  <p className="text-muted text-sm">
    Frühere Fassungen und Verlauf aus der Zeit an einem anderen Ort sind
    verborgen. Sehen kann sie nur, wer dort das Recht dazu hat.
  </p>
);

/**
 * The page with the history of an object, below the head of its place: what was done, filtered and
 * bundled, and beside it two versions. The caller has checked who may see it.
 */
export function HistoryView({
  object,
  path,
  query,
  kinds,
  tools,
  above,
  hidesPast = false,
  list,
  compare,
}: {
  object: {
    href: string;
    name: string;
    /** Of a task. */
    shortId?: string;
    icon: IconName;
    /** In place of the icon. */
    sign?: ReactNode;
  };
  /** Of this page. */
  path: string;
  query: Query;
  /** What the object has at all. */
  kinds: readonly HistoryKind[];
  /** In the head, behind the way back. */
  tools?: ReactNode;
  /** Above the entries. */
  above?: ReactNode;
  /** Whether some of it is from another place, where the reader may not see it. */
  hidesPast?: boolean;
  list: Pick<ComponentProps<typeof HistoryList>, "first" | "load"> & {
    /** Whether the page has its heading here and not in the head of the place. */
    isTitle: boolean;
  };
  /** Null without any version. */
  compare:
    | (Omit<ComponentProps<typeof VersionChoice>, "path" | "filter"> & {
        view: CompareView;
        /** What the view shows, and the restoring. */
        children: ReactNode;
      })
    | null;
}) {
  const { isTitle, ...entries } = list;
  const Title = isTitle ? "h1" : "h2";
  const filter = filterOf(query, kinds);
  const asked = Object.fromEntries(
    ["von", "bis", "ansicht"].flatMap((key) => {
      const value = query[key];
      return typeof value === "string" ? [[key, value]] : [];
    }),
  );
  const isComparing = compare !== null && Object.keys(asked).length > 0;
  const filters = Object.values(FILTERS).filter(({ kind }) =>
    kinds.includes(kind),
  );
  return (
    <>
      <header className="border-rule col-span-full flex min-h-12 min-w-0 items-center gap-1.5 border-b px-1 py-1 md:px-4">
        <HistoryBack
          href={object.href}
          label={`Zurück zu ${object.name}`}
          className={buttonClass("quiet", "square")}
        >
          <Icon name="back" />
        </HistoryBack>
        {tools}
        <Title className="font-[650]">Verlauf</Title>
        <ShortId copy id={object.shortId} />
        <HistoryBack
          href={object.href}
          className="text-muted hover:text-fg min-h-target ml-1 flex min-w-0 items-center gap-1.5 text-sm"
        >
          {object.sign ?? <Icon name={object.icon} />}
          <span className="truncate">{object.name}</span>
        </HistoryBack>
      </header>
      <div className="@container col-start-2 row-start-2 min-w-0">
        <HistoryPanes
          isComparing={isComparing}
          list={
            <div className="flex flex-col gap-4 p-4 pb-10 md:px-6">
              <Choice
                label="Filter"
                items={[{ label: "Alles", kind: null }, ...filters].map(
                  ({ label, kind }) => ({
                    label,
                    href: historyHref(path, kind, asked),
                    isCurrent: kind === filter,
                  }),
                )}
              />
              {above}
              {hidesPast && <HiddenPast />}
              <HistoryList
                // Another filter is another list.
                key={filter ?? "all"}
                {...entries}
                path={path}
                filter={filter}
                now={new Date().toISOString()}
                dayHeading={isTitle ? "h2" : "h3"}
                compared={
                  isComparing
                    ? [compare.sides.from, compare.sides.to].filter(
                        (side) => typeof side === "number",
                      )
                    : []
                }
                canCompare={compare?.sides.from !== undefined}
              />
            </div>
          }
        >
          <Compare
            path={path}
            filter={filter}
            isAsked={isComparing}
            hidesPast={hidesPast}
            compare={compare}
          />
        </HistoryPanes>
      </div>
    </>
  );
}

function Compare({
  path,
  filter,
  isAsked,
  hidesPast,
  compare,
}: Pick<ComponentProps<typeof HistoryView>, "path" | "compare"> & {
  filter: HistoryFilter;
  /** Whether somebody chose what is compared. */
  isAsked: boolean;
  hidesPast: boolean;
}) {
  if (!compare) {
    return (
      <p className="text-muted">
        {hidesPast
          ? "Noch gibt es keine Fassung, die du sehen kannst."
          : "Noch gibt es keine Fassung."}
      </p>
    );
  }
  const { view, children, ...choice } = compare;
  const { from, to } = choice.sides;
  return (
    <>
      {isAsked && (
        <Link
          replace
          scroll={false}
          href={historyHref(path, filter)}
          className={`${buttonClass("quiet")} -ml-3 self-start @min-[53.75rem]:hidden`}
        >
          <Icon name="back" />
          Zur Liste
        </Link>
      )}
      <VersionChoice {...choice} path={path} filter={filter} />
      {from === undefined ? (
        <p className="text-muted text-sm">
          {hidesPast
            ? "Das ist die erste Fassung, die du sehen kannst."
            : "Das ist die erste Fassung."}{" "}
          Sobald jemand den Text ändert, lassen sich hier Fassungen vergleichen.
        </p>
      ) : (
        <Choice
          label="Ansicht"
          items={VIEWS.map(({ view: of, value, label }) => ({
            label,
            href: historyHref(path, filter, {
              von: from,
              bis: to,
              ansicht: value,
            }),
            isCurrent: of === view,
          }))}
        />
      )}
      {children}
    </>
  );
}
