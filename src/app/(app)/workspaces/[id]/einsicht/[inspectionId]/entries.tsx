"use client";

import Link from "next/link";
import { useMemo } from "react";
import { DataTable } from "@/app/_ui/data-table";
import { OlderButton } from "@/app/_ui/older-button";
import { useOlder } from "@/app/_ui/use-older";
import { inspectionPath } from "@/lib/auth/routes";
import type { BaseEntry } from "@/lib/bases";
import {
  addressOf,
  Chips,
  Empty,
} from "../../bases/[baseId]/tabellen/[tableId]/entry-value";
import { inspectedEntriesAction } from "./actions";
import { useInspected } from "./guard";
import type { EntryPart } from "./parts";
import {
  inspectedValue,
  isEmptyValue,
  type InspectedField,
  type InspectedValue,
} from "./values";

/** Of a list, whose rows stay low, or whole. */
export function ValueWords({
  value,
  short = false,
}: {
  value: InspectedValue;
  short?: boolean;
}) {
  const { type, texts, isList, more, hidden, unavailable } = value;
  if (isEmptyValue(value)) return <Empty />;
  if (isList || hidden + unavailable > 0) {
    return (
      <Chips
        names={texts}
        more={more}
        hidden={hidden}
        unavailable={unavailable}
        short={short}
      />
    );
  }
  const text = texts.join(", ");
  const href = short ? undefined : addressOf(type, text);
  if (href) {
    return (
      <a
        href={href}
        {...(type === "url" && {
          target: "_blank",
          rel: "noopener noreferrer",
        })}
        className="wrap-anywhere underline"
      >
        {text}
      </a>
    );
  }
  return (
    <span className={short ? "line-clamp-2 wrap-anywhere" : "wrap-anywhere"}>
      {text}
    </span>
  );
}

/** With the people that its part names. */
type Item = BaseEntry & Pick<EntryPart, "people">;
const withPeople = ({ items, people, next }: EntryPart) => ({
  items: items.map((entry): Item => ({ ...entry, people })),
  next,
});

const PREVIEWED = 4;

/** The entries of a table with all of their values. Further parts load on a click alone. */
export function EntryList({
  tableId,
  fields: [, ...fields],
  first,
}: {
  tableId: string;
  /** The first one names the entry. */
  fields: InspectedField[];
  first: EntryPart;
}) {
  const { workspaceId, inspectionId } = useInspected();
  const start = useMemo(() => withPeople(first), [first]);
  const list = useOlder(start, async (after) => {
    const part = await inspectedEntriesAction(inspectionId, tableId, after);
    return part && withPeople(part);
  });
  if (list.items.length === 0) {
    return <p className="text-muted text-sm">Keine Einträge.</p>;
  }
  const valueOf = (field: InspectedField, entry: Item) =>
    inspectedValue(field, entry, entry.people);
  return (
    <>
      <DataTable<Item>
        label="Einträge"
        rows={list.items}
        name={({ name }) => name ?? "Ohne Namen"}
        // Not as address of the row, which would load ahead of time.
        renderName={({ id }, usual) => (
          <Link
            href={inspectionPath(workspaceId, inspectionId, {
              kind: "base_entry",
              id,
            })}
            prefetch={false}
          >
            {usual}
          </Link>
        )}
        subline={(entry) =>
          fields
            .map((field) => valueOf(field, entry).texts.join(", "))
            .filter(Boolean)
            .slice(0, PREVIEWED)
            .join(", ")
        }
        columns={fields.map((field) => ({
          key: field.id,
          title: field.name,
          width: 176,
          render: (entry) => <ValueWords value={valueOf(field, entry)} short />,
        }))}
      />
      <OlderButton list={list}>Weitere laden</OlderButton>
    </>
  );
}
