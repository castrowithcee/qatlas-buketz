"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";
import { Log } from "@/app/_ui/log/log";
import { loadOlderLines } from "./actions";
import { LineCheck, LineMute } from "./alert-check";
import { withCheck } from "./alert-row";
import { ContentList, LineContents } from "./contents";
import type { AuditRow } from "./rows";
import type { AuditCheck } from "@/lib/audit";

type Props = Omit<
  ComponentProps<typeof Log<AuditRow>>,
  "load" | "renderExtra" | "revise"
> & {
  workspaceId: string;
  /** The query of the search, for loading older lines. */
  query: string;
};

/** The shared log with what only the audit log of a workspace has. */
export function AuditLog({ workspaceId, query, ...log }: Props) {
  // What was checked here: older pages and other lines of the same alert are not read again.
  const [checked, setChecked] = useState(new Map<string, AuditCheck>());
  return (
    <Log<AuditRow>
      {...log}
      load={(after) => loadOlderLines(workspaceId, query, log.now, after)}
      revise={(row) => {
        const check = row.alert && checked.get(row.alert.id);
        return check ? withCheck(row, check, log.timeZone) : row;
      }}
      renderExtra={(row) => (
        <>
          {row.alert && (
            <LineCheck
              workspaceId={workspaceId}
              alert={row.alert}
              onChecked={(check) =>
                setChecked((now) => new Map(now).set(check.id, check))
              }
            />
          )}
          {row.alert && row.mutable && (
            <LineMute workspaceId={workspaceId} alertId={row.alert.id} />
          )}
          {row.contents ? (
            <ContentList items={row.contents} />
          ) : (
            <LineContents
              workspaceId={workspaceId}
              lineId={row.id}
              trashHref={row.trash}
            />
          )}
          <Link
            prefetch={false}
            className="min-h-target text-muted inline-flex items-center self-start underline"
            href={`${log.path}?vorgang=${row.id}`}
          >
            Link zu diesem Vorgang
          </Link>
        </>
      )}
    />
  );
}
