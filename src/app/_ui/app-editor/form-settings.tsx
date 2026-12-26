import { useState } from "react";
import { findEntriesAction } from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/part-actions";
import { Select } from "../choice";
import { FormSetupFields } from "../entry-form/form-setup";
import { LinkField } from "../entry-form/link-field";
import { TextInput } from "./inputs";
import { changeOf, pageTable } from "./kind-settings";
import type { BlockSettingsProps } from "./kinds";
import { withValue } from "./pages";

/** What is set of a form and of a button, see kinds.ts. */

export function FormSettings({ block, options, onChange }: BlockSettingsProps) {
  return (
    block.type === "form" && (
      <FormSetupFields
        form={block}
        id={block.id}
        tables={options.tables}
        linkNote="Wer die App nutzt, sieht die Namen der verknüpften Einträge."
        onChange={changeOf(onChange, "form")}
      />
    )
  );
}

export const noEntryYet = (tableName = "Tabelle") =>
  `„${tableName}“ hat noch keinen Eintrag, auf den ein Knopf wirken kann.`;

/** On a page of kind free of the rules of all tables, and with the entry that the button acts on. */
export function ButtonSettings(props: BlockSettingsProps) {
  const { block, page, options, onChange } = props;
  const [refusal, setRefusal] = useState<string | null>(null);
  const table = pageTable(props);
  if (block.type !== "button" || (page.kind === "list" && !table)) return null;
  const change = changeOf(onChange, "button");
  const rules = options.rules.filter(
    ({ tableId }) => !table || tableId === table.id,
  );
  const rule = rules.find(({ id }) => id === block.ruleId);
  const nameOf = (tableId: string) =>
    options.tables.find(({ id }) => id === tableId)?.name;

  function choose(ruleId: string) {
    const next = rules.find(({ id }) => id === ruleId);
    if (!next) return;
    let entryId = block.type === "button" ? block.entryId : undefined;
    if (page.kind === "free" && next.tableId !== rule?.tableId) {
      entryId = options.entries.find(
        ({ tableId }) => tableId === next.tableId,
      )?.id;
      if (!entryId) return setRefusal(noEntryYet(nameOf(next.tableId)));
    }
    setRefusal(null);
    change((one) => ({
      ...withValue(one, "entryId", entryId),
      ruleId: next.id,
      // A label of its own stays.
      label: one.label === rule?.label ? next.label : one.label,
    }));
  }
  return (
    <>
      <Select
        label="Löst diese Regel aus"
        options={[
          ...(rule ? [] : [{ id: block.ruleId, name: "Gibt es nicht mehr" }]),
          ...rules.map(({ id, label, tableId }) => ({
            id,
            name: table ? label : `${label} (${nameOf(tableId) ?? "Tabelle"})`,
          })),
        ]}
        value={block.ruleId}
        onChange={({ target }) => choose(target.value)}
      />
      {refusal && (
        <p role="status" className="text-notice text-xs">
          {refusal}
        </p>
      )}
      {rule && !rule.usable && (
        <p role="status" className="text-notice text-xs">
          Diese Regel läuft gerade nicht. Der Knopf tut dann nichts.
        </p>
      )}
      {page.kind === "free" && rule && (
        <PressedEntry
          key={rule.tableId}
          {...{ options }}
          tableId={rule.tableId}
          tableName={nameOf(rule.tableId) ?? "Tabelle"}
          value={block.entryId}
          onChange={(entryId) => change((one) => ({ ...one, entryId }))}
        />
      )}
      <TextInput
        label="Beschriftung"
        maxLength={200}
        emptyNote="Ohne Beschriftung geht es nicht."
        value={block.label}
        onChange={(label, visit) =>
          change((one) => ({ ...one, label }), `label:${block.id}:${visit}`)
        }
      />
    </>
  );
}

/** By id, of entries that were found here: the server names them only when the editor is loaded again. */
const foundNames = new Map<string, string>();

/** The entry that a button acts on. It keeps the one it has until another one is chosen, since it needs one. */
function PressedEntry({
  options: { baseId, entries },
  tableId,
  tableName,
  value,
  onChange,
}: {
  options: BlockSettingsProps["options"];
  tableId: string;
  tableName: string;
  value: string | undefined;
  onChange: (entryId: string) => void;
}) {
  const [isChanging, setChanging] = useState(false);
  const known = entries.find(({ id }) => id === value);
  const name = known
    ? (known.name ?? "Ohne Namen")
    : (foundNames.get(value ?? "") ?? "Gewählter Eintrag");
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <LinkField
        label={`Eintrag in „${tableName}“, auf den der Knopf wirkt`}
        name="Eintrag"
        multiple={false}
        chosen={value && !isChanging ? [{ id: value, name }] : []}
        find={async (q) => {
          const found = await findEntriesAction(baseId, tableId, q);
          return found && { data: found.hits, more: found.more };
        }}
        onChange={([next]) => {
          setChanging(!next);
          if (!next) return;
          foundNames.set(next.id, next.name);
          onChange(next.id);
        }}
      />
      <p className="text-muted text-xs">
        {value && isChanging
          ? `Bis du einen anderen wählst, bleibt es bei „${name}“.`
          : "Wer die App nutzt, erfährt nicht, welcher es ist."}
      </p>
    </div>
  );
}
