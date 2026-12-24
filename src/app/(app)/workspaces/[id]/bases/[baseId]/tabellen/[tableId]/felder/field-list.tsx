"use client";

import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { controlClass, Select } from "@/app/_ui/choice";
import { conversionStateText } from "@/app/_ui/base-conversion-text";
import { DeleteBaseSheet } from "@/app/_ui/delete-base";
import { DragArea, DragHandle } from "@/app/_ui/drag";
import {
  BASE_FIELD_TYPE_ICONS,
  BASE_FIELD_TYPE_LABELS,
} from "@/app/_ui/field-type-labels";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { flatList } from "@/app/_ui/property";
import { Rename } from "@/app/_ui/rename";
import { useScript } from "@/app/_ui/use-script";
import { RowSwipe } from "@/app/_ui/swipe-row";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import { changeBaseFieldAction } from "../../../../field-actions";
import { useOfferMainAction } from "../../../main-action";
import { CreateFieldSheet, EditFieldSheet } from "./field-sheets";
import { typeText } from "./field-text";
import type { People, ShownField } from "./types";

export function FieldList({
  workspaceId,
  baseId,
  tableId,
  fields,
  people,
  canManage,
}: {
  workspaceId: string;
  baseId: string;
  tableId: string;
  fields: ShownField[];
  people: People;
  canManage: boolean;
}) {
  const script = useScript();
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ShownField["id"] | null>(null);
  /** As it was when renaming began, so that a change of others is noticed. */
  const [renaming, setRenaming] = useState<ShownField | null>(null);
  const [deleting, setDeleting] = useState<ShownField | null>(null);
  const [notice, setNotice] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);
  const place = { workspaceId, baseId, tableId };
  useOfferMainAction(canManage ? "Feld" : null, () => setCreating(true));

  const needle = search.trim().toLocaleLowerCase("de");
  const found = fields.filter(
    (field) =>
      (type === "" || field.type === type) &&
      `${field.name}\n${field.description}`
        .toLocaleLowerCase("de")
        .includes(needle),
  );
  // In a filtered list the place behind a neighbour would not be the one seen.
  const sortable = canManage && found.length === fields.length;
  const types = [...new Set(fields.map((field) => field.type))];
  const edited = fields.find((field) => field.id === editing);

  function send(field: ShownField, sent: Record<string, string>) {
    const form = new FormData();
    const all = {
      ...place,
      fieldId: field.id,
      version: String(field.version),
      ...sent,
    };
    for (const [name, value] of Object.entries(all)) form.set(name, value);
    return changeBaseFieldAction(null, form);
  }
  async function move(field: ShownField, sent: Record<string, string>) {
    setNotice(null);
    try {
      const state = await send(field, sent);
      if (state?.tone === "error") {
        setNotice({ tone: "error", text: state.message });
      }
    } catch {
      setNotice({ tone: "error", text: "Verschieben fehlgeschlagen." });
    }
  }

  return (
    <div className="flex max-w-3xl min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Feld suchen"
          placeholder="Feld suchen"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className={`${controlClass} flex-1 basis-48`}
        />
        <div className="min-w-0 flex-1 basis-32">
          <Select
            label="Typ"
            hideLabel
            value={type}
            onChange={(event) => setType(event.target.value)}
            empty="Alle Typen"
            options={types.map((id) => ({
              id,
              name: BASE_FIELD_TYPE_LABELS[id],
            }))}
          />
        </div>
        <span role="status" className="text-muted text-sm">
          {found.length === 1 ? "1 Feld" : `${found.length} Felder`}
        </span>
      </div>
      {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
      <DragArea
        onDrop={({ item, after }) => {
          const field = fields.find(({ id }) => id === item);
          if (field) {
            void move(field, { command: "move", after: after ?? "" });
          }
        }}
      >
        <ul aria-label="Felder" data-drag-list="fields" className={flatList}>
          {found.map((field) => {
            const index = fields.indexOf(field);
            return (
              <li
                key={field.id}
                data-drag-item={sortable ? field.id : undefined}
                className={`flex min-h-14 items-center gap-2 py-1 ${field.type === "formula" ? "flex-wrap" : ""}`}
              >
                {sortable && <DragHandle />}
                <Icon
                  name={BASE_FIELD_TYPE_ICONS[field.type]}
                  className="text-muted size-4 shrink-0"
                />
                <div className="flex min-w-0 flex-[1_1_8rem] flex-col text-sm">
                  {renaming?.id === field.id ? (
                    <Rename
                      name={renaming.name}
                      label="Name des Felds"
                      maxLength={ENTRY_NAME_MAX_LENGTH}
                      save={async (name) => {
                        const state = await send(renaming, {
                          command: "save",
                          name,
                        });
                        if (state?.tone === "error") return state.message;
                      }}
                      onClose={() => setRenaming(null)}
                    />
                  ) : (
                    <span className="font-semibold wrap-anywhere">
                      {field.name}
                    </span>
                  )}
                  <span className="text-muted wrap-anywhere">
                    {field.detail ?? typeText(field)}
                  </span>
                  {field.conversion && (
                    <span className="font-medium">
                      {conversionStateText(field.conversion)}
                    </span>
                  )}
                  {field.written && (
                    <span className="formula-example">{field.written}</span>
                  )}
                  {field.description !== "" && (
                    <span className="wrap-anywhere whitespace-pre-wrap">
                      {field.description}
                    </span>
                  )}
                </div>
                {canManage && field.type === "formula" && (
                  <Button
                    aria-label={`Formel von ${field.name} bearbeiten`}
                    onClick={() => setEditing(field.id)}
                    className="shrink-0 noscript:hidden"
                  >
                    Bearbeiten
                  </Button>
                )}
                {canManage && (
                  <span data-drag-menu className="flex shrink-0">
                    {script && (
                      <RowSwipe>
                        <Menu
                          label={`Aktionen für Feld ${field.name}`}
                          look="quiet"
                          items={[
                            {
                              id: "edit",
                              label: "Bearbeiten",
                              icon: "sliders",
                            },
                            { id: "rename", label: "Umbenennen", icon: "edit" },
                            {
                              id: "up",
                              label: "Nach oben",
                              icon: "up",
                              disabled: index === 0,
                            },
                            {
                              id: "down",
                              label: "Nach unten",
                              icon: "down",
                              disabled: index === fields.length - 1,
                            },
                            // The first field names the entries and cannot go.
                            ...(index > 0
                              ? [
                                  {
                                    id: "delete",
                                    label: "Löschen",
                                    icon: "trash" as const,
                                    separated: true,
                                    danger: true,
                                  },
                                ]
                              : []),
                          ]}
                          onSelect={(id) => {
                            if (id === "edit") setEditing(field.id);
                            else if (id === "rename") setRenaming(field);
                            else if (id === "delete") setDeleting(field);
                            else void move(field, { command: id });
                          }}
                        />
                      </RowSwipe>
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </DragArea>
      {found.length === 0 && (
        <p className="text-muted text-sm">Kein Feld passt.</p>
      )}
      {canManage && deleting && (
        <DeleteBaseSheet
          key={deleting.id}
          target={{
            kind: "field",
            baseId,
            tableId,
            fieldId: deleting.id,
            version: deleting.version,
          }}
          name={deleting.name}
          onClose={() => setDeleting(null)}
        />
      )}
      {canManage && creating && (
        <CreateFieldSheet
          place={place}
          people={people}
          onClose={() => setCreating(false)}
          onCreated={(fieldId, hasOptions) => {
            setCreating(false);
            if (hasOptions) setEditing(fieldId);
          }}
        />
      )}
      {canManage && edited && (
        <EditFieldSheet
          key={edited.id}
          place={place}
          field={edited}
          people={people}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
