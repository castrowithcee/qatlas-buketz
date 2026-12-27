"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { Log } from "@/app/_ui/log/log";
import { loadOlderLines } from "./actions";
import { ContentList, LineContents } from "./contents";
import type { AuditRow } from "./rows";

type Props = Omit<
  ComponentProps<typeof Log<AuditRow>>,
  "load" | "renderExtra"
> & {
  workspaceId: string;
  /** The query of the search, for loading older lines. */
  query: string;
};

/** The shared log with what only the audit log of a workspace has. */
export function AuditLog({ workspaceId, query, ...log }: Props) {
  return (
    <Log<AuditRow>
      {...log}
      load={(after) => loadOlderLines(workspaceId, query, log.now, after)}
      renderExtra={(row) => (
        <>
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
