import type { Checked, Reference } from "./check";
import type { Range } from "./errors";
import { escapeName, tokenize, type NamePart, type Token } from "./lexer";
import type { FormulaSchema } from "./schema";

/** Between names, which people write, and ids, which survive a new name. */

type Edit = Range & { text: string };

function edit(source: string, edits: Edit[]): string {
  let text = "";
  let at = 0;
  for (const { start, end, text: replacement } of edits.sort(
    (a, b) => a.start - b.start,
  )) {
    text += source.slice(at, start) + replacement;
    at = end;
  }
  return text + source.slice(at);
}

/** Of a formula without errors: every field by its id, everything else as it was written. */
export const toStored = (source: string, references: Reference[]) =>
  edit(
    source,
    references.flatMap(({ start, end, ...reference }) =>
      reference.kind === "field"
        ? [
            {
              start,
              end,
              text: reference.fields.map(({ id }) => `{#${id}}`).join("."),
            },
          ]
        : [],
    ),
  );

/** A stored formula with other fields. Null when one of them has no replacement. */
export function replaceFields(
  source: string,
  references: Reference[],
  idOf: (fieldId: string, paths: string[][]) => string | null,
): string | null {
  const edits: Edit[] = [];
  for (const reference of references) {
    if (reference.kind !== "field") continue;
    let { paths } = reference;
    const ids: string[] = [];
    for (const { id } of reference.fields) {
      const other = idOf(id, paths);
      if (other === null) return null;
      ids.push(`{#${other}}`);
      paths = paths.map((path) => [...path, id]);
    }
    const { start, end } = reference;
    edits.push({ start, end, text: ids.join(".") });
  }
  return edit(source, edits);
}

/**
 * With the names of today. Where a name would not lead back to the same field, the id stays, so
 * that saving a formula again never changes what it means.
 */
export function toDisplay(
  source: string,
  checked: Checked,
  schema: FormulaSchema,
  tableId: string,
): string {
  const edits: Edit[] = [];
  const { tokens } = checked;
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index]!.kind !== "field") continue;
    // Fields that follow each other without a gap make up one path.
    let last = index;
    while (
      tokens[last + 1]?.kind === "dot" &&
      tokens[last + 2]?.kind === "field"
    ) {
      last += 2;
    }
    const parts = tokens
      .slice(index, last + 1)
      .flatMap((token) => (token.kind === "field" ? token.parts : []));
    edits.push({
      start: tokens[index]!.start,
      end: tokens[last]!.end,
      text: pathToText(parts, schema, tableId, isStep(tokens, index)),
    });
    index = last;
  }
  for (const reference of checked.references) {
    // A field that got such a name since then would take its place.
    if (
      reference.kind === "boolean" &&
      schema.find(tableId, source.slice(reference.start, reference.end)) !==
        "missing"
    ) {
      edits.push({
        ...reference,
        text: reference.value ? "TRUE()" : "FALSE()",
      });
    }
  }
  return edit(source, edits);
}

/** Whether the token stands behind something else than a field, as in current.{Region}. */
function isStep(tokens: Token[], index: number): boolean {
  const before = tokens[index - 1];
  return (
    (before?.kind === "space" ? tokens[index - 2] : before)?.kind === "dot"
  );
}

function pathToText(
  parts: NamePart[],
  schema: FormulaSchema,
  tableId: string,
  isStep: boolean,
): string {
  const fields = parts.map((part) =>
    "id" in part ? schema.field(part.id) : undefined,
  );
  const names = fields.map((field) =>
    field && (field.state ?? "present") === "present" ? field.name : null,
  );
  // Behind something else than a field the first one tells its table itself.
  const from = isStep ? fields[0]?.tableId : tableId;
  const leadsBack = (text: string) => {
    const tokens = tokenize(text);
    const [token] = tokens;
    if (from === undefined || tokens.length !== 1) return false;
    const read =
      token!.kind === "field"
        ? token!.parts
        : token!.kind === "name"
          ? [{ name: token!.name }]
          : null;
    const found = read && schema.resolve(from, read);
    return (
      Array.isArray(found) &&
      found.length === fields.length &&
      found.every((field, index) => field === fields[index])
    );
  };
  if (names.every((name) => name !== null)) {
    const candidates = [false, true].map(
      (dots) => `{${names.map((name) => escapeName(name, dots)).join(".")}}`,
    );
    if (isStep && names.length === 1) candidates.unshift(names[0]!);
    const text = candidates.find(leadsBack);
    if (text) return text;
  }
  return parts
    .map((part, index) => {
      const name = names[index];
      const table =
        index === 0 ? from : fields[index - 1]?.link?.target?.tableId;
      if (name && table !== undefined) {
        const found = schema.resolve(table, [{ name }]);
        if (Array.isArray(found) && found[0] === fields[index]) {
          const text = `{${escapeName(name, true)}}`;
          if (tokenize(text).length === 1) return text;
        }
      }
      return "id" in part
        ? `{#${part.id}}`
        : `{${escapeName(part.name, true)}}`;
    })
    .join(".");
}
