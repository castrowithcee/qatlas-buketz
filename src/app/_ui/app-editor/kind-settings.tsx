import { useState } from "react";
import { entryDisplay } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/view-options";
import type { AppEditorOptions } from "@/lib/apps";
import { MAX_APP_TEXT, type AppBlock } from "@/lib/apps/format";
import type { BaseFilter } from "@/lib/bases/entry-filter";
import { holdsNoValue } from "@/lib/fields/value";
import { Check, Select } from "../choice";
import { ConditionChips, ConditionSheet } from "../condition-chips";
import { NO_CONDITIONS, type ConditionField } from "../conditions";
import { PickMenu } from "../pick-menu";
import { TextInput } from "./inputs";
import type { BlockSettingsProps } from "./kinds";
import { OwnSelect } from "./own-select";
import { switchView, withValue } from "./pages";

/** What is set of a block of each kind, see kinds.ts. */

type Table = AppEditorOptions["tables"][number];
type ViewBlock = Extract<AppBlock, { type: "view" }>;

/** Changes the block if it still is of this type. */
export function changeOf<T extends AppBlock["type"]>(
  onChange: BlockSettingsProps["onChange"],
  type: T,
) {
  return (
    change: (
      block: Extract<AppBlock, { type: T }>,
    ) => Extract<AppBlock, { type: T }>,
    gesture?: string,
  ) =>
    onChange(
      (block) =>
        block.type === type
          ? change(block as Extract<AppBlock, { type: T }>)
          : block,
      gesture,
    );
}

export function TextSettings({ block, onChange }: BlockSettingsProps) {
  if (block.type !== "text") return null;
  const change = changeOf(onChange, "text");
  return (
    <>
      <TextInput
        label="Text"
        multiline
        maxLength={MAX_APP_TEXT}
        value={block.text}
        onChange={(text, visit) =>
          change((one) => ({ ...one, text }), `text:${block.id}:${visit}`)
        }
      />
      <Check
        checked={block.heading ?? false}
        onChange={({ target }) =>
          change((one) => withValue(one, "heading", target.checked))
        }
      >
        Als Überschrift
      </Check>
    </>
  );
}

export const pageTable = ({ page, options }: BlockSettingsProps) =>
  page.kind === "list"
    ? options.tables.find(({ id }) => id === page.tableId)
    : undefined;

function FieldSelect({
  label,
  fields,
  value,
  onChange,
}: {
  label: string;
  fields: { id: string; name: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const isGone = !fields.some(({ id }) => id === value);
  return (
    <Select
      label={label}
      options={[
        ...(isGone ? [{ id: value, name: "Feld gibt es nicht mehr" }] : []),
        ...fields,
      ]}
      value={value}
      onChange={({ target }) => onChange(target.value)}
    />
  );
}

export function FieldSettings(props: BlockSettingsProps) {
  const { block, onChange, ownFields } = props;
  const table = pageTable(props);
  if (block.type !== "field" || !table) return null;
  const change = changeOf(onChange, "field");
  const field = table.fields.find(({ id }) => id === block.fieldId);
  const isOwn = ownFields.has(block.fieldId);
  return (
    <>
      <FieldSelect
        label="Feld der Tabelle"
        fields={table.fields.filter(({ type }) => !holdsNoValue(type))}
        value={block.fieldId}
        onChange={(fieldId) =>
          change((one) => {
            const next = { ...one, fieldId };
            const takes = table.fields.find(({ id }) => id === fieldId);
            return takes?.editable && !ownFields.has(fieldId)
              ? next
              : withValue(next, "editable", undefined);
          })
        }
      />
      <Check
        checked={block.large ?? false}
        onChange={({ target }) =>
          change((one) => withValue(one, "large", target.checked))
        }
      >
        Groß anzeigen
      </Check>
      {field?.editable && (
        <div>
          <Check
            checked={!isOwn && (block.editable ?? false)}
            disabled={isOwn}
            onChange={({ target }) =>
              change((one) => withValue(one, "editable", target.checked))
            }
          >
            In der App bearbeitbar
          </Check>
          {isOwn && <p className="text-muted text-xs">{OWN_NOTE}</p>}
        </div>
      )}
    </>
  );
}

const OWN_NOTE =
  "Bleibt nur lesbar: Die App erkennt über dieses Feld die eigenen Einträge.";

export function LinkedSettings(props: BlockSettingsProps) {
  const { block, onChange } = props;
  const table = pageTable(props);
  if (block.type !== "linked" || !table) return null;
  const change = changeOf(onChange, "linked");
  return (
    <FieldSelect
      label="Verknüpfungsfeld"
      fields={table.fields.filter(({ type }) => type === "link")}
      value={block.fieldId}
      onChange={(fieldId) => change((one) => ({ ...one, fieldId }))}
    />
  );
}

type View = Table["views"][number];
/** Views, charts and figures are offered each among their like. */
const likeness = (view: View | undefined) =>
  view?.isNumber ? "number" : view?.presentation === "chart" ? "chart" : "view";

/** What the filter of the bases offers for the fields of a table. */
function conditionFields(
  table: Table,
  { people, baseId }: Pick<AppEditorOptions, "people" | "baseId">,
): ConditionField[] {
  const fields = table.fields.filter(({ type }) => type !== "button");
  if (fields.length === 0) return [];
  return entryDisplay(
    fields.map(({ reads, options, ...field }) => ({
      ...field,
      options,
      reads: reads && { type: reads, format: null, options },
      ...{ format: null, description: "", required: false, defaultValue: null },
    })),
    people,
    baseId,
  ).conditions!;
}

export function ViewSettings({
  block,
  options,
  ownFields,
  onChange,
}: BlockSettingsProps) {
  const [dropped, setDropped] = useState<string[]>([]);
  const [isNesting, setNesting] = useState(false);
  if (block.type !== "view") return null;
  const change = changeOf(onChange, "view");
  const { tables } = options;
  const all = tables.flatMap((table) =>
    table.views.map((view) => ({ view, table })),
  );
  const chosen = all.find(({ view }) => view.id === block.viewId);
  const like = likeness(chosen?.view);
  const fields = chosen ? conditionFields(chosen.table, options) : [];
  const filter = block.filter ?? NO_CONDITIONS;
  const setFilter = (next: BaseFilter) =>
    change((one) =>
      withValue(
        one,
        "filter",
        next.conditions.length > 0 ? (next as ViewBlock["filter"]) : undefined,
      ),
    );
  const editable = block.editable ?? [];
  return (
    <>
      <PickMenu
        label="Ansicht"
        empty="Die Ansicht gibt es nicht mehr"
        value={block.viewId}
        items={all
          .filter(({ view }) => likeness(view) === like)
          .map(({ view, table }) => ({
            id: view.id,
            label: `${view.name} (${table.name})`,
          }))}
        onChange={(id) => {
          const next = all.find(({ view }) => view.id === id);
          if (!next) return;
          setDropped(switchView(block, next.view, next.table, tables).dropped);
          change((one) => switchView(one, next.view, next.table, tables).block);
        }}
      />
      {dropped.length > 0 && (
        <p role="status" className="text-notice text-xs">
          {`Entfernt, weil es zu dieser Ansicht nicht passt: ${dropped.join(", ")}. „Rückgängig“ holt es zurück.`}
        </p>
      )}
      {chosen && fields.length > 0 && (
        <fieldset className="min-w-0 text-sm">
          <legend className="mb-1">Zusätzlicher Filter</legend>
          <div className="flex flex-wrap items-center gap-1">
            <ConditionChips
              {...{ fields, filter }}
              onFilter={setFilter}
              onNest={() => setNesting(true)}
            />
          </div>
          {isNesting && (
            <ConditionSheet
              {...{ fields, filter }}
              onFilter={setFilter}
              onClose={() => setNesting(false)}
            />
          )}
        </fieldset>
      )}
      {chosen && (
        <OwnSelect
          label="Nur eigene Einträge"
          value={block.own}
          table={chosen.table}
          tables={tables}
          onChange={(own) => change((one) => withValue(one, "own", own))}
        />
      )}
      {chosen && chosen.view.presentation !== "chart" && (
        <fieldset className="min-w-0 text-sm">
          <legend className="mb-1">In der App bearbeitbar</legend>
          {chosen.view.shows.flatMap((id) => {
            const field = chosen.table.fields.find((one) => one.id === id);
            if (!field?.editable) return [];
            const isOwn = ownFields.has(id);
            const isOn = !isOwn && editable.includes(id);
            return [
              <div key={id}>
                <Check
                  checked={isOn}
                  disabled={isOwn}
                  onChange={() =>
                    change((one) => {
                      const before = one.editable ?? [];
                      const next = isOn
                        ? before.filter((other) => other !== id)
                        : [...before, id];
                      return withValue(
                        one,
                        "editable",
                        next.length > 0 ? next : undefined,
                      );
                    })
                  }
                >
                  {field.name}
                </Check>
                {isOwn && <p className="text-muted text-xs">{OWN_NOTE}</p>}
              </div>,
            ];
          })}
        </fieldset>
      )}
    </>
  );
}
