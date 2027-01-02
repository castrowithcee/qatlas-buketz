import { z } from "zod";

/**
 * What an assistant is shown of the input of a tool. Everything here is paid for in each conversation, so it holds what
 * helps to write a call, not what only refuses a wrong one: the input itself checks that.
 */

type Schema = Record<string, unknown>;

/** In meta(): the description says all of what may stand there, so only the type is shown with it. */
export const SAID = { isSaid: true };

const typesOf = ({ type, anyOf }: Schema): unknown[] => [
  ...new Set(anyOf ? (anyOf as Schema[]).flatMap(typesOf) : [type]),
];
const typed = (types: unknown[]) => ({
  type: types.length === 1 ? types[0] : types,
});
const isOnly = (schema: Schema, ...names: string[]) =>
  Object.keys(schema).every((name) => names.includes(name));

function oneOf(choices: Schema[]): Schema {
  const flat = choices.flatMap((one) =>
    isOnly(one, "anyOf") ? (one.anyOf as Schema[]) : [one],
  );
  const isAnyText = flat.some(
    (one) => one.type === "string" && isOnly(one, "type"),
  );
  // An id beside any text is a text.
  const left = flat.filter(
    (one) => !(isAnyText && one.format && isOnly(one, "type", "format")),
  );
  return left.every((one) => isOnly(one, "type"))
    ? typed(typesOf({ anyOf: left }))
    : { anyOf: left };
}

function short(schema: Schema): Schema {
  const { description, isSaid, properties, items, anyOf, ...rest } = schema;
  const said = description ? { description } : {};
  if (isSaid) return { ...said, ...typed(typesOf(schema)) };
  for (const name of ["$schema", "pattern", "propertyNames"]) delete rest[name];
  if (rest.maximum === Number.MAX_SAFE_INTEGER) delete rest.maximum;
  if (rest.minimum === Number.MIN_SAFE_INTEGER) delete rest.minimum;
  return {
    ...said,
    ...rest,
    ...(typeof rest.additionalProperties === "object" && {
      additionalProperties: short(rest.additionalProperties as Schema),
    }),
    ...(items ? { items: short(items as Schema) } : {}),
    ...(anyOf ? oneOf((anyOf as Schema[]).map(short)) : {}),
    ...(properties
      ? {
          // By name, so that an input may be called like something of the schema.
          properties: Object.fromEntries(
            Object.entries(properties).map(([name, one]) => [name, short(one)]),
          ),
        }
      : {}),
  };
}

export const shownSchema = (input: z.ZodObject): Schema =>
  short(z.toJSONSchema(input, { io: "input" }));

/** The input as it checks a call, which tells of itself only what is shown. */
export function shown(input: z.ZodObject) {
  const standard = input["~standard"];
  const schema = shownSchema(input);
  return {
    "~standard": {
      ...standard,
      jsonSchema: { ...standard.jsonSchema, input: () => schema },
    },
  };
}
