import { BASE_FIELD_TYPE_LABELS } from "../field-type-labels";
import type { TemplatePreview } from "./actions";
import { counted } from "./words";

/** The tables, apps and entries of the template of a base. */
export function BaseContents({
  base: { tables, apps, entries },
}: {
  base: NonNullable<TemplatePreview["base"]>;
}) {
  return (
    <>
      <p>
        {entries
          ? `Mit ${counted(entries, "Eintrag", "Einträgen")} als Beispiel`
          : "Ohne Einträge"}
      </p>
      {tables.map((table) => (
        <div key={table.id}>
          <h3 className="font-semibold wrap-anywhere">{table.name}</h3>
          <ul
            aria-label={`Felder von ${table.name}`}
            className="list-disc pl-5"
          >
            {table.fields.map(({ id, name, type }) => (
              <li key={id} className="wrap-anywhere">
                {name}{" "}
                <span className="text-muted">
                  ({BASE_FIELD_TYPE_LABELS[type]})
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {apps.length > 0 && (
        <div>
          <h3 className="font-semibold">Apps</h3>
          <ul className="list-disc pl-5">
            {apps.map(({ id, name }) => (
              <li key={id} className="wrap-anywhere">
                {name}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
