import type { AppEditorOptions } from "@/lib/apps";
import { Select } from "../choice";
import { ownPaths } from "./pages";

type Table = AppEditorOptions["tables"][number];

/** Which entries are shown: all, or only those of the person, with the way to that person. */
export function OwnSelect({
  label,
  value,
  table,
  tables,
  onChange,
}: {
  label: string;
  value: string[] | undefined;
  table: Table;
  tables: Table[];
  onChange: (own: string[] | undefined) => void;
}) {
  const paths = ownPaths(table, tables).map(({ path, label }) => ({
    id: path.join(),
    name: label,
  }));
  const chosen = value?.join() ?? "";
  const isLost = chosen !== "" && !paths.some(({ id }) => id === chosen);
  return (
    <div className="flex flex-col gap-1">
      <Select
        label={label}
        empty="Alle Einträge"
        options={[
          ...paths,
          ...(isLost
            ? [{ id: chosen, name: "Nur eigene: der Weg besteht nicht mehr" }]
            : []),
        ]}
        value={chosen}
        onChange={({ target }) =>
          onChange(target.value ? target.value.split(",") : undefined)
        }
      />
      {paths.length === 0 && (
        <p className="text-muted text-xs">
          {`Für „Nur eigene“ braucht „${table.name}“ ein Personenfeld oder eine Verknüpfung in diese Base mit einem Personenfeld.`}
        </p>
      )}
    </div>
  );
}
