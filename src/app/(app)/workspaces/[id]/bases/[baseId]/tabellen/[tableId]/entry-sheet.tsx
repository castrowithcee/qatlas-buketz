"use client";

import { Sheet } from "@/app/_ui/sheet";
import type { BaseEntry } from "@/lib/bases";
import { entryName } from "./entry-text";
import { useSource } from "./source";
import { ValueCell, ValueHost } from "./value-host";

/** All fields of an entry below each other, each saved on its own. */
export function EntrySheet({
  entry,
  onClose,
}: {
  entry: BaseEntry;
  onClose: () => void;
}) {
  const { fields, people } = useSource();
  return (
    <Sheet
      title={entryName(entry, fields, people)}
      onClose={onClose}
      footer={null}
    >
      <ValueHost entryId={entry.id}>
        <ul aria-label="Felder" className="flex flex-col">
          {fields.map((field) => (
            <li key={field.id} className="@container">
              <ValueCell entry={entry} field={field} labelled />
              {field.description !== "" && (
                <p className="text-muted pb-1 text-xs wrap-anywhere whitespace-pre-wrap">
                  {field.description}
                </p>
              )}
            </li>
          ))}
        </ul>
      </ValueHost>
    </Sheet>
  );
}
