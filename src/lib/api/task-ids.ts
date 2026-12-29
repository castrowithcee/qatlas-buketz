import { z } from "zod";
import { anyOf, orNone } from "./params";

/**
 * Wherever a request names a task by its id, it can name it by its short id as well. The schemas of an endpoint
 * mark these places with the functions below. The marked schemas take ids alone: withTaskIds has put them
 * there before the handler reads the request. task-ids.test.ts fails for a new place without a mark.
 */

export type Means = {
  /** The task lies in the trash. */
  deleted?: true;
  /** The value of this field of a base, where only a link to tasks has their ids. */
  fieldId?: string;
};
/** The id for a text, ids as they are. */
export type IdOf = (text: string, means?: Means) => string;
/** The value with ids instead of short ids. beside: the object that holds the value. */
type Place = (
  value: unknown,
  idOf: IdOf,
  beside: Record<string, unknown>,
) => unknown;

const places = new WeakMap<z.ZodType, Place>();
const mark = <S extends z.ZodType>(schema: S, place: Place): S => {
  places.set(schema, place);
  return schema;
};
const text =
  (means?: Means): Place =>
  (value, idOf) =>
    typeof value === "string" ? idOf(value, means) : value;
const listed = (value: string, idOf: IdOf) =>
  value
    .split(",")
    .map((one) => (one === "none" ? one : idOf(one)))
    .join(",");
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const described = (...parts: (string | undefined)[]) =>
  z.uuid().meta({ description: parts.filter(Boolean).join(" ") });

/** The id of a task in a path or a body. */
export const taskId = (description?: string) =>
  mark(
    described(
      description,
      "The id of a task, or its short id such as WEB-12. Below a project the number alone is enough.",
    ),
    text(),
  );
/** The same of one that is in the trash. */
export const deletedTaskId = () =>
  mark(
    described("The id of a task in the trash, or its short id such as WEB-12."),
    text({ deleted: true }),
  );
/** The id of an object whose kind stands beside it. */
export const linkedId = () =>
  mark(
    described("Of a task its short id such as WEB-12 as well."),
    (value, idOf, { kind }) =>
      kind === "task" ? text()(value, idOf, {}) : value,
  );
/** The query parameter for one of several tasks, or for none. */
export const taskList = (description: string) =>
  mark(
    anyOf(orNone, `${description} Short ids such as WEB-12 count as well.`),
    (value, idOf) => (typeof value === "string" ? listed(value, idOf) : value),
  );
/** Query parameters by their name, among them that of taskList. */
export const withTaskList = <S extends z.ZodType>(name: string, schema: S) =>
  mark(schema, (value, idOf) =>
    isObject(value) && typeof value[name] === "string"
      ? { ...value, [name]: listed(value[name], idOf) }
      : value,
  );

const linksOf = (fieldId: string, value: unknown, idOf: IdOf): unknown =>
  Array.isArray(value)
    ? value.map((one) => linksOf(fieldId, one, idOf))
    : typeof value === "string"
      ? idOf(value, { fieldId })
      : value;
/** New values of an entry of a base by field. */
export const withLinkedTasks = <S extends z.ZodType>(schema: S) =>
  mark(schema, (value, idOf) =>
    isObject(value)
      ? Object.fromEntries(
          Object.entries(value).map(([fieldId, one]) => [
            fieldId,
            // A link has a list, a text is one alone.
            Array.isArray(one) ? linksOf(fieldId, one, idOf) : one,
          ]),
        )
      : value,
  );

function conditions(filter: unknown, idOf: IdOf): unknown {
  if (!isObject(filter)) return filter;
  if (Array.isArray(filter.conditions)) {
    return {
      ...filter,
      conditions: filter.conditions.map((one) => conditions(one, idOf)),
    };
  }
  if (typeof filter.fieldId === "string") {
    return { ...filter, values: linksOf(filter.fieldId, filter.values, idOf) };
  }
  return Object.fromEntries(
    Object.entries(filter).map(([fieldId, wanted]) => [
      fieldId,
      isObject(wanted)
        ? Object.fromEntries(
            Object.entries(wanted).map(([comparison, value]) => [
              comparison,
              linksOf(fieldId, value, idOf),
            ]),
          )
        : linksOf(fieldId, wanted, idOf),
    ]),
  );
}
/** A filter of the entries of a base, also as JSON in a query parameter. */
export const withLinkConditions = <S extends z.ZodType>(schema: S) =>
  mark(schema, (value, idOf) => {
    if (typeof value !== "string") return conditions(value, idOf);
    try {
      return JSON.stringify(conditions(JSON.parse(value), idOf));
    } catch {
      return value;
    }
  });

/** For the description of the API: whether the value is one id that can be a short id. */
export const takesShortId = (schema: z.ZodType) =>
  places.has(schema) && schema instanceof z.ZodUUID;

/** The schemas directly inside of another one, with the key of a field. */
export function* innerSchemas(
  schema: z.ZodType,
): Generator<[key: string | null, schema: z.ZodType]> {
  const inner = schema.def as unknown as Record<string, z.ZodType>;
  switch (schema.def.type) {
    case "object":
      for (const [key, field] of Object.entries(
        (schema as z.ZodObject).shape,
      )) {
        yield [key, field as z.ZodType];
      }
      break;
    case "array":
      yield [null, inner.element!];
      break;
    case "tuple":
      for (const item of inner.items as unknown as z.ZodType[]) {
        yield [null, item];
      }
      break;
    case "record":
      yield [null, inner.keyType!];
      yield [null, inner.valueType!];
      break;
    case "union":
      for (const option of inner.options as unknown as z.ZodType[]) {
        yield [null, option];
      }
      break;
    case "intersection":
      yield [null, inner.left!];
      yield [null, inner.right!];
      break;
    case "pipe":
      yield [null, inner.in!];
      yield [null, inner.out!];
      break;
    case "lazy":
      yield [null, (inner.getter as unknown as () => z.ZodType)()];
      break;
    default:
      if (inner.innerType) yield [null, inner.innerType];
  }
}

export const isMarked = (schema: z.ZodType) => places.has(schema);

const known = new WeakMap<z.ZodType, boolean>();
/** Whether something in the schema names a task. */
export function namesTasks(
  schema: z.ZodType,
  above = new Set<z.ZodType>(),
): boolean {
  if (places.has(schema)) return true;
  const answer = known.get(schema);
  if (answer !== undefined) return answer;
  if (above.has(schema)) return false;
  above.add(schema);
  const found = [...innerSchemas(schema)].some(([, inner]) =>
    namesTasks(inner, above),
  );
  if (above.size === 1 || found) known.set(schema, found);
  above.delete(schema);
  return found;
}

/** The value with what `idOf` says at the marked places. Whatever does not fit the schema stays as it is. */
export function replaceIn(
  schema: z.ZodType,
  value: unknown,
  idOf: (path: string[]) => IdOf,
  path: string[] = [],
  beside: Record<string, unknown> = {},
): unknown {
  const place = places.get(schema);
  if (place) return place(value, idOf(path), beside);
  if (value === undefined || value === null || !namesTasks(schema)) {
    return value;
  }
  const inside = (inner: z.ZodType, one: unknown, key: string | number) =>
    replaceIn(inner, one, idOf, [...path, String(key)], beside);
  if (schema instanceof z.ZodObject) {
    if (!isObject(value)) return value;
    const next = { ...value };
    for (const [key, field] of innerSchemas(schema)) {
      if (Object.hasOwn(value, key!)) {
        next[key!] = replaceIn(
          field,
          value[key!],
          idOf,
          [...path, key!],
          value,
        );
      }
    }
    return next;
  }
  if (schema instanceof z.ZodArray) {
    const [[, element]] = [...innerSchemas(schema)] as [[null, z.ZodType]];
    return Array.isArray(value)
      ? value.map((one, index) => inside(element, one, index))
      : value;
  }
  // A union, whose options leave an id that one of them put there, or a wrapper.
  return [...innerSchemas(schema)].reduce<unknown>(
    (now, [, inner]) => replaceIn(inner, now, idOf, path, beside),
    value,
  );
}
