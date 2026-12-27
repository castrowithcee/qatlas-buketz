"use client";

import Link from "next/link";
import { useEffect, useState, type ComponentProps } from "react";
import { Notice } from "@/app/_ui/form";
import { Log } from "@/app/_ui/log/log";
import { OlderButton } from "@/app/_ui/older-button";
import { useOlder } from "@/app/_ui/use-older";
import { loadContents, loadOlderLines } from "./actions";
import type { AuditRow, ContentView } from "./rows";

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
            <LineContents workspaceId={workspaceId} lineId={row.id} />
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

function ContentList({ items }: { items: (ContentView & { id?: string })[] }) {
  return (
    <ul aria-label="Betroffene Inhalte" className="divide-line divide-y">
      {items.map((item, index) => (
        <li key={item.id ?? index} className="py-2 wrap-anywhere">
          <b className="block font-medium">{item.name}</b>
          <span className="text-muted text-[0.8125rem]">
            {item.notes.join(", ")}
          </span>
          {item.change && (
            <span className="block">
              <del className="text-muted mr-2">
                <span className="sr-only">Vorher: </span>
                {item.change.before}
              </del>
              <ins className="no-underline">
                <span className="sr-only">Nachher: </span>
                {item.change.after}
              </ins>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

type Contents = NonNullable<Awaited<ReturnType<typeof loadContents>>>;

function LineContents(line: { workspaceId: string; lineId: string }) {
  const { workspaceId, lineId } = line;
  const [first, setFirst] = useState<Contents | null>();
  useEffect(() => {
    loadContents(workspaceId, lineId, null)
      .catch(() => null)
      .then(setFirst);
  }, [workspaceId, lineId]);
  if (first === undefined) {
    return <p role="status">Inhalte werden geladen …</p>;
  }
  if (first === null) {
    return (
      <Notice tone="error">
        Die Inhalte konnten nicht geladen werden. Lade die Seite neu.
      </Notice>
    );
  }
  return <Loaded {...line} first={first} />;
}

function Loaded({
  workspaceId,
  lineId,
  first,
}: {
  workspaceId: string;
  lineId: string;
  first: Contents;
}) {
  const list = useOlder(first, (after) =>
    loadContents(workspaceId, lineId, after),
  );
  return (
    <>
      <ContentList items={list.items} />
      <OlderButton list={list}>Weitere Inhalte laden</OlderButton>
    </>
  );
}
