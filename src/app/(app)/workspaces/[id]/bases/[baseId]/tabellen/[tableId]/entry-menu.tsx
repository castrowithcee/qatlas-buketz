"use client";

import { useState } from "react";
import { COPY, copyLink } from "@/app/_ui/copy-link";
import { Notice } from "@/app/_ui/form";
import { ItemActions } from "@/app/_ui/item-view";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { useWatch, withWatch, type Said } from "@/app/_ui/watch";
import { baseEntryPath } from "@/lib/auth/routes";
import type { BaseEntry } from "@/lib/bases";
import { useSource, type EntrySource } from "./source";

/** What can be done with an entry wherever it is shown. */
export const entryActions = ({
  duplicate,
  remove,
}: EntrySource): MenuItem[] => [
  COPY,
  ...(duplicate
    ? [
        {
          id: "duplicate",
          label: "Eintrag duplizieren",
          icon: "copy" as const,
        },
      ]
    : []),
  ...(remove
    ? [
        {
          id: "delete",
          label: "Eintrag löschen",
          icon: "trash" as const,
          separated: true,
          danger: true,
        },
      ]
    : []),
];

/** Does what was chosen of entryActions. Null when there is nothing to say about it. */
export async function runEntryAction(
  id: string,
  entry: BaseEntry,
  { place, duplicate, remove }: EntrySource,
): Promise<Said | null> {
  if (id === "delete") {
    remove!([entry]);
    return null;
  }
  if (id === "duplicate") {
    const error = await duplicate!(entry);
    return error === null ? null : { tone: "error", text: error };
  }
  const { workspaceId, baseId, tableId } = place;
  return copyLink(baseEntryPath(workspaceId, baseId, tableId, entry.id));
}

/** The menu of the open entry, in its head. */
export function OpenEntryMenu({ entry }: { entry: BaseEntry }) {
  const source = useSource();
  const [said, setSaid] = useState<Said | null>(null);
  const watch = useWatch({ kind: "base_entry", id: entry.id }, (tone, text) =>
    setSaid({ tone, text }),
  );
  return (
    <>
      <ItemActions>
        <Menu
          label="Aktionen"
          look="quiet"
          items={withWatch(entryActions(source), watch.items)}
          onToggle={watch.load}
          onSelect={async (id) => {
            if (watch.select(id)) return;
            setSaid(null);
            setSaid(await runEntryAction(id, entry, source));
          }}
        />
      </ItemActions>
      {said && <Notice tone={said.tone}>{said.text}</Notice>}
    </>
  );
}
