import type { FieldType } from "@/lib/fields/value";
import type { StoredViewOptions } from "@/lib/views/rules";

/**
 * What becomes of the saved views of a project in a template and in what is made of it. They must never do
 * something else than they did, so each of these returns null for one that would. Without database access.
 */

type Types = ReadonlyMap<string, FieldType>;
type Ids = ReadonlyMap<string, string>;

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DATE = /\d{4}-\d{2}-\d{2}/;
/** As fieldKey in _ui/display-options.ts. */
const FIELD = "feld.";
const fieldOf = (key: string): string | null => {
  const id = key.slice(FIELD.length);
  return key.startsWith(FIELD) && ID.test(id) ? id.toLowerCase() : null;
};

/** Whether the value of a filter is a certain person or day. "Ich" and "ohne" are none. */
function isFixed(key: string, value: string, types: Types): boolean {
  if (key === "zustaendig" || key === "agent") return ID.test(value);
  if (key === "deadline") return DATE.test(value);
  const id = fieldOf(key);
  const type = id === null ? undefined : types.get(id);
  return type === "person"
    ? ID.test(value)
    : type === "date" && DATE.test(value);
}

/** Without the people and days in its filters. A filter by nothing else goes, and the view with it. */
export function viewWithoutPeople(
  options: StoredViewOptions,
  types: Types,
): StoredViewOptions | null {
  const filters = Object.entries(options.filters).map(
    ([key, values]) =>
      [key, values.filter((value) => !isFixed(key, value, types))] as const,
  );
  return filters.some(([, values]) => values.length === 0)
    ? null
    : { ...options, filters: Object.fromEntries(filters) };
}

/**
 * ids: of the entries and fields that shall be named for those that are, when a template is saved and when it is used.
 * What is missing there does not exist.
 */
export function viewWithIds(
  options: StoredViewOptions,
  types: Types,
  ids: Ids,
): StoredViewOptions | null {
  const keyOf = (key: string): string | null => {
    const field = fieldOf(key);
    if (field === null) return key;
    const id = ids.get(field);
    return id ? `${FIELD}${id}` : null;
  };
  const isEntry = (key: string) =>
    ["status", "typ", "etikett"].includes(key) ||
    ["single_select", "multi_select"].includes(
      types.get(fieldOf(key) ?? "") ?? "",
    );
  const filters: Record<string, string[]> = {};
  for (const [key, values] of Object.entries(options.filters)) {
    const next = keyOf(key);
    const known = values.map((value) =>
      isEntry(key) && ID.test(value) ? ids.get(value.toLowerCase()) : value,
    );
    const kept = known.filter((value) => value !== undefined);
    if (next === null || kept.length < known.length) return null;
    // Two can have become the same one.
    filters[next] = [...new Set(kept)];
  }
  const group = keyOf(options.group);
  const sort = keyOf(options.sort);
  if (group === null || sort === null) return null;
  // Without one of its columns a view still shows the same tasks.
  const { fields, widths } = options;
  return {
    ...options,
    ...{ filters, group, sort },
    fields: fields && fields.flatMap((key) => keyOf(key) ?? []),
    ...(widths && {
      widths: Object.fromEntries(
        Object.entries(widths).flatMap(([key, width]) => {
          const next = keyOf(key);
          return next === null ? [] : [[next, width] as const];
        }),
      ),
    }),
  };
}
