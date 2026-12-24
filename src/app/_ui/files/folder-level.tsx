"use client";

import { useEffect, useState } from "react";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import { Button } from "../button";
import { Notice } from "../form";
import { Icon } from "../icons";
import { Target } from "../page-sheets";
import { INDENTED, INDENTED_LEVELS } from "../page-tree-part";

type Folder = { id: string; name: string };
type Level = { items: Folder[]; next: string | null };

/** The folders of one level as targets, over the API: server actions would wait for each other. */
export function FolderLevel({
  workspaceId,
  placeId,
  parent = null,
  depth = 0,
  without,
  now,
  onChoose,
}: {
  workspaceId: string;
  placeId: string;
  parent?: Folder | null;
  depth?: number;
  /** What moves cannot go into itself. */
  without: string[];
  /** Where it lies already. */
  now: string | null | undefined;
  onChoose: (folderId: string) => void;
}) {
  const [level, setLevel] = useState<Level | null>(null);
  /** The part that is wanted: null for the first one. A new object asks again. */
  const [wanted, setWanted] = useState<{ cursor: string | null }>({
    cursor: null,
  });
  const [answered, setAnswered] = useState<{ of: object; ok: boolean }>();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const loading = answered?.of !== wanted;
  const parentId = parent?.id;

  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    const query = new URLSearchParams({
      kind: "folder",
      place: placeId,
      limit: "100",
      fields: "id,name",
      ...(parentId && { folder: parentId }),
      ...(wanted.cursor && { cursor: wanted.cursor }),
    });
    async function load() {
      const response = await fetch(
        `${API_V1_PREFIX}workspaces/${workspaceId}/file-entries?${query}`,
        { signal },
      );
      if (!response.ok) throw new Error(String(response.status));
      const page: { data: Folder[]; nextCursor: string | null } =
        await response.json();
      setLevel((before) => ({
        items: [...(wanted.cursor ? before!.items : []), ...page.data],
        next: page.nextCursor,
      }));
      setAnswered({ of: wanted, ok: true });
    }
    load().catch(() => {
      if (!signal.aborted) setAnswered({ of: wanted, ok: false });
    });
    return () => abort.abort();
  }, [workspaceId, placeId, parentId, wanted]);

  const toggle = (id: string) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };
  const items = level?.items.filter(({ id }) => !without.includes(id)) ?? [];
  return (
    <div className={depth > 0 && depth <= INDENTED_LEVELS ? INDENTED : ""}>
      {items.length > 0 && (
        <ul aria-label={parent ? `Ordner in „${parent.name}“` : "Ordner"}>
          {items.map((folder) => (
            <li key={folder.id}>
              <div className="flex items-center">
                <Button
                  look="quiet"
                  aria-expanded={open.has(folder.id)}
                  aria-label={`Ordner in „${folder.name}“ zeigen`}
                  onClick={() => toggle(folder.id)}
                  className="shrink-0"
                >
                  <Icon
                    name="chevron"
                    className={`size-3 ${open.has(folder.id) ? "" : "-rotate-90"}`}
                  />
                </Button>
                <Target
                  label={folder.name}
                  now={folder.id === now}
                  onChoose={() => onChoose(folder.id)}
                />
              </div>
              {open.has(folder.id) && (
                <FolderLevel
                  workspaceId={workspaceId}
                  placeId={placeId}
                  parent={folder}
                  depth={depth + 1}
                  without={without}
                  now={now}
                  onChoose={onChoose}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {loading ? (
        <p role="status" className="text-muted py-1">
          Ordner werden geladen.
        </p>
      ) : !answered.ok ? (
        <div className="flex flex-col items-start gap-2 py-1">
          <Notice tone="error">Die Ordner konnten nicht geladen werden.</Notice>
          <Button onClick={() => setWanted({ ...wanted })}>Erneut laden</Button>
        </div>
      ) : level?.next ? (
        <Button look="quiet" onClick={() => setWanted({ cursor: level.next })}>
          Weitere Ordner laden
        </Button>
      ) : (
        parent &&
        items.length === 0 && (
          <p className="text-muted py-1">Keine Ordner darin.</p>
        )
      )}
    </div>
  );
}
