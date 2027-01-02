import Link from "next/link";
import { toLogRow } from "../../protokoll/rows";
import { dayName, LogSign } from "@/app/_ui/log/row-parts";
import type { AuditLine } from "@/lib/audit";
import { workspaceLogPath } from "@/lib/auth/routes";
import { toLocalTime } from "@/lib/tasks/local-time";

export const RECENT_LINES = 4;

/** The youngest lines of the audit log, shown as the log shows them. */
export function RecentSection({
  workspaceId,
  lines,
  now,
  timeZone,
}: {
  workspaceId: string;
  lines: AuditLine[];
  now: string;
  timeZone: string;
}) {
  const path = workspaceLogPath(workspaceId);
  const today = toLocalTime(now, timeZone).date;
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="text-base font-semibold">Zuletzt</h2>
        <Link
          href={path}
          className="text-accent min-h-target inline-flex items-center text-sm underline"
        >
          Protokoll
        </Link>
      </div>
      {lines.length === 0 ? (
        <p className="text-muted text-sm">Noch keine Vorgänge.</p>
      ) : (
        <ul className="border-rule border-b">
          {lines.map((line) => {
            const row = toLogRow(line, workspaceId, timeZone);
            const { date, time } = toLocalTime(row.at, timeZone);
            return (
              <li key={row.id}>
                <Link
                  prefetch={false}
                  href={`${path}?vorgang=${row.id}`}
                  className="border-rule hover:bg-raise flex min-h-14 items-center gap-3 border-t px-1 py-1.5 text-sm"
                >
                  <LogSign avatar={row.avatar} />
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    <span className="block">
                      <b className="font-semibold">{row.who}</b> {row.what}
                    </span>
                    <span className="text-muted block text-[0.8125rem]">
                      {[
                        `${dayName(date, today)}, ${time}`,
                        ...(row.cells ?? []),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
