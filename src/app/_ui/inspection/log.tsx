import Link from "next/link";
import type { listInspectionLog } from "@/lib/inspection";
import { logText } from "@/lib/inspection/text";
import { Avatar } from "../actor";
import { buttonClass } from "../button";
import { Icon } from "../icons";
import { flatList } from "../property";

export const LOG_ENTRIES_PER_PAGE = 50;
const BEFORE = "vor";
/** What the address says of the part that is shown. */
export type LogQuery = Promise<{ [BEFORE]?: string | string[] }>;

// At most 18 digits, so that the value always fits the bigint of the database.
export async function readBefore(query: LogQuery): Promise<string | null> {
  const before = (await query)[BEFORE];
  return typeof before === "string" && /^[1-9]\d{0,17}$/.test(before)
    ? before
    : null;
}

/** Entries of the log, the newest first, with the ways to the older ones. */
export function InspectionLog({
  page: { items, next },
  before,
  path,
  mine,
  timeZone,
  former,
}: {
  page: NonNullable<Awaited<ReturnType<typeof listInspectionLog>>>;
  before: string | null;
  path: string;
  /** Whether the reader is the member that all of it is about. */
  mine: boolean;
  timeZone: string;
  /** Marked names of those who have left, by id. */
  former?: Map<string, string>;
}) {
  const time = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  const marked = <T extends { id: string; name: string }>(person: T): T => ({
    ...person,
    name: former?.get(person.id) ?? person.name,
  });
  // The entry of the departure itself needs no mark.
  const shown = items.map((entry) => ({
    ...entry,
    member:
      entry.member && entry.kind !== "departed"
        ? marked(entry.member)
        : entry.member,
    inspection: entry.inspection && {
      ...entry.inspection,
      member: marked(entry.inspection.member),
    },
  }));
  return (
    <>
      {items.length === 0 ? (
        <p className="text-muted text-sm">Noch keine Einträge.</p>
      ) : (
        <ol aria-label="Protokoll" className={`${flatList} text-sm`}>
          {shown.map((entry) => (
            <li key={entry.id} className="flex items-start gap-2.5 py-3">
              {entry.account ? (
                <Avatar name={entry.account.name} id={entry.account.id} />
              ) : (
                <Icon name="clock" className="text-muted mx-0.5 size-4.5" />
              )}
              <span className="flex min-w-0 flex-col">
                <span className="wrap-anywhere whitespace-pre-line">
                  {entry.account && (
                    <b className="font-semibold">{`${entry.account.name} `}</b>
                  )}
                  {logText(entry, { mine, timeZone })}
                </span>
                <time
                  dateTime={entry.at}
                  className="text-muted text-[0.8125rem]"
                >
                  {time.format(new Date(entry.at))}
                </time>
              </span>
            </li>
          ))}
        </ol>
      )}
      {(before || next) && (
        <nav aria-label="Seiten" className="flex flex-wrap gap-2">
          {before && (
            <Link href={path} className={buttonClass()}>
              Zu den neuesten Einträgen
            </Link>
          )}
          {next && (
            <Link
              href={`${path}?${new URLSearchParams({ [BEFORE]: next })}`}
              className={buttonClass()}
            >
              Ältere Einträge
            </Link>
          )}
        </nav>
      )}
    </>
  );
}
