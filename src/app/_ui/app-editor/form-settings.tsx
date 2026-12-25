import { Select } from "../choice";
import { FormSetupFields } from "../entry-form/form-setup";
import { TextInput } from "./inputs";
import { changeOf, pageTable } from "./kind-settings";
import type { BlockSettingsProps } from "./kinds";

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

export function ButtonSettings(props: BlockSettingsProps) {
  const { block, options, onChange } = props;
  const table = pageTable(props);
  if (block.type !== "button" || !table) return null;
  const change = changeOf(onChange, "button");
  const rules = options.rules.filter(({ tableId }) => tableId === table.id);
  const rule = rules.find(({ id }) => id === block.ruleId);
  return (
    <>
      <Select
        label="Löst diese Regel aus"
        options={[
          ...(rule ? [] : [{ id: block.ruleId, name: "Gibt es nicht mehr" }]),
          ...rules.map(({ id, label }) => ({ id, name: label })),
        ]}
        value={block.ruleId}
        onChange={({ target }) => {
          const next = rules.find(({ id }) => id === target.value);
          if (!next) return;
          change((one) => ({
            ...one,
            ruleId: next.id,
            // A label of its own stays.
            label: one.label === rule?.label ? next.label : one.label,
          }));
        }}
      />
      {rule && !rule.usable && (
        <p role="status" className="text-notice text-xs">
          Diese Regel läuft gerade nicht. Der Knopf tut dann nichts.
        </p>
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
