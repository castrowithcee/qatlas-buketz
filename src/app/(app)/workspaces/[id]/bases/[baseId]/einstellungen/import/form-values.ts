import type { BaseDecision } from "@/lib/import/bases/mapping";
import type { BaseCsvColumn, CsvFieldType } from "@/lib/import/bases/csv";
import type { BaseOverwrite } from "@/lib/import/bases/execute";
import type { BaseCsvRequest } from "@/lib/import/bases/upload";
import type { BaseMappingKind } from "@/lib/import/bases/rules";
import type { BaseFieldType } from "@/lib/fields/value";

type Object = Pick<BaseDecision, "kind" | "table" | "field" | "source">;

/** The name part of the inputs of one object of the source. */
export const objectKey = ({ kind, table, field, source }: Object) =>
  JSON.stringify([kind, table, field, source]);

/** The mapping form as decisions. Only what differs from what it showed counts. */
export function mappingDecisions(form: FormData): BaseDecision[] {
  const decisions: BaseDecision[] = [];
  const text = (name: string) => String(form.get(name) ?? "");
  for (const name of new Set(form.keys())) {
    if (!name.startsWith("choice:")) continue;
    const key = name.slice("choice:".length);
    const choice = text(name);
    const type = form.has(`type:${key}`) ? text(`type:${key}`) : null;
    const isNewType =
      choice === "new" && type !== null && type !== text(`initialType:${key}`);
    if (choice === text(`initial:${key}`) && !isNewType) continue;
    const [kind, table, field, source] = JSON.parse(key) as [
      BaseMappingKind,
      string | null,
      string | null,
      string,
    ];
    const isTarget = choice !== "new" && choice !== "skip";
    decisions.push({
      kind,
      table,
      field,
      source,
      action: isTarget ? "existing" : (choice as "new" | "skip"),
      target: isTarget ? choice : null,
      type: choice === "new" && type ? (type as BaseFieldType) : null,
    });
  }
  return decisions;
}

/** What to overwrite, undefined for nothing. */
export function overwriteChoice(form: FormData): BaseOverwrite | undefined {
  if (form.get("all") !== null) return "different";
  const chosen = form.getAll("chosen").map((value) => {
    const [table, id] = JSON.parse(String(value)) as [string, string];
    return { table, id };
  });
  return chosen.length > 0 ? chosen : undefined;
}

/** The form of the columns as the request to read the file. */
export function csvRequest(form: FormData): BaseCsvRequest {
  const text = (name: string) => String(form.get(name) ?? "");
  const delimiter = text("delimiter") as BaseCsvRequest["delimiter"];
  // Only the delimiter: the file is looked at again.
  if (text("intent") === "detect") return { delimiter };
  const columns: BaseCsvColumn[] = [];
  for (let n = 0; form.has(`column.${n}`); n++) {
    const column = Number(text(`column.${n}`));
    const use = text(`use.${n}`);
    if (use === "originId" || use === "description") {
      columns.push({ column, to: use });
    } else if (use === "field") {
      const type = text(`type.${n}`) as CsvFieldType;
      const format = text(`format.${n}`);
      columns.push({
        column,
        to: "field",
        name: text(`name.${n}`),
        type,
        ...(type === "number" && format && { format: JSON.parse(format) }),
      });
    }
  }
  return {
    delimiter,
    decimalSeparator: text("decimalSeparator") as "," | ".",
    slashDates: text("slashDates") as BaseCsvRequest["slashDates"],
    listSeparator: text("listSeparator") || ",",
    tableName: text("tableName"),
    columns,
  };
}
