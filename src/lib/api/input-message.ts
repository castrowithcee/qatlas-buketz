import type { z } from "zod";
import type { $ZodType, $ZodTypes } from "zod/v4/core";

/**
 * What a refused input should have been. zod tells of a union either nothing or only of the option
 * that came closest, so the other ones are read from the schema. Never holds a value of the input.
 */

type Issue = z.core.$ZodIssue;
type Path = readonly PropertyKey[];

const isObject = (value: unknown) =>
  typeof value === "object" && value !== null;
const isGeneric = (message: string) => message === "Invalid input";
const known = (schema: $ZodType) => (schema as $ZodTypes)._zod.def;

/** The schemas that a value at this path may have to meet. */
function schemasAt(schema: $ZodType, path: Path): $ZodType[] {
  const def = known(schema);
  switch (def.type) {
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "nonoptional":
    case "readonly":
    case "catch":
      return schemasAt(def.innerType, path);
    case "pipe":
      // The form of the input counts, but what a transformation made of it has the parts.
      return path.length === 0
        ? schemasAt(def.in, path)
        : [def.in, def.out].flatMap((side) => schemasAt(side, path));
    case "lazy":
      return schemasAt(def.getter(), path);
    case "union":
      return path.length === 0
        ? [schema]
        : def.options.flatMap((option) => schemasAt(option, path));
  }
  if (path.length === 0) return [schema];
  const [key, ...rest] = path;
  switch (def.type) {
    case "object": {
      const part = Object.hasOwn(def.shape, key!)
        ? def.shape[key as string]
        : undefined;
      return part ? schemasAt(part, rest) : [];
    }
    case "array":
      return schemasAt(def.element, rest);
    case "record":
      return schemasAt(def.valueType, rest);
    default:
      return [];
  }
}

/** What a check of the schema says that it expects, as "Expected <form>.". */
function ownForm(checks: readonly z.core.$ZodCheck[] = []) {
  for (const { _zod } of checks) {
    const told = _zod.def.error?.({} as never);
    const message = typeof told === "string" ? told : told?.message;
    const form = /^Expected (.*?)\.?$/.exec(message ?? "")?.[1];
    if (form) return form;
  }
}

/** The values and forms the schema takes, in words. */
function formsOf(schema: $ZodType): string[] {
  const def = known(schema);
  switch (def.type) {
    case "union":
      return def.options.flatMap(formsOf);
    case "nullable":
      return [...formsOf(def.innerType), "null"];
    case "optional":
    case "default":
    case "prefault":
    case "nonoptional":
    case "readonly":
    case "catch":
      return formsOf(def.innerType);
    case "pipe":
      return formsOf(def.in);
    case "lazy":
      return formsOf(def.getter());
    case "enum":
      return Object.values(def.entries).map(String);
    case "literal":
      return def.values.map(String);
    case "string":
      return [
        ownForm(def.checks) ??
          ("format" in def && def.format === "uuid" ? "a UUID" : "a string"),
      ];
    case "array":
      return ["a list"];
    case "object":
    case "record":
      return ["an object"];
    case "null":
      return ["null"];
    case "number":
    case "boolean":
      return [`a ${def.type}`];
    default:
      return [];
  }
}

function expected(schemas: $ZodType[]): string {
  const forms = [...new Set(schemas.flatMap(formsOf))];
  const last = forms.pop();
  if (last === undefined) return "";
  return `Expected ${forms.length ? `${forms.join(", ")} or ` : ""}${last}.`;
}

const OTHER_KIND = 10_000;
/** How far the input is from an option: another kind of thing, another variant, or only parts. */
function distance(issues: readonly Issue[]): number {
  return issues.reduce((sum, { path, code, input }) => {
    if (path.length === 0 && code !== "unrecognized_keys")
      return sum + OTHER_KIND;
    return sum + (code === "invalid_value" && input !== undefined ? 100 : 1);
  }, 0);
}

/** The key by whose values the forms of an object differ, with all of these values. */
function variantOf(options: readonly $ZodType[]) {
  const [first] = options;
  const def = first && known(first);
  if (def?.type !== "object") return null;
  for (const key of Object.keys(def.shape)) {
    const values = options.map((option) =>
      schemasAt(option, [key]).filter((it) =>
        ["literal", "enum"].includes(known(it).type),
      ),
    );
    const told = new Set(values.map(expected));
    if (told.size > 1 && !told.has("")) return { key, values: values.flat() };
  }
  return null;
}

/** What is wrong with an object that none of several forms fits, by the closest of them. Empty if none is one. */
function closest(
  union: $ZodType | undefined,
  errors: readonly (readonly Issue[])[],
): string {
  const def = union && known(union);
  const options = def?.type === "union" ? def.options : [];
  const distances = errors.map(distance);
  const least = Math.min(...distances);
  if (least >= OTHER_KIND) return "";
  const variant = variantOf(options);
  const wrong = errors.map((issues) =>
    issues.find(
      ({ path }) => variant && path.length === 1 && path[0] === variant.key,
    ),
  );
  if (variant && wrong.every(Boolean)) {
    const missing = wrong[0]!.input === undefined ? "It is missing. " : "";
    return `'${variant.key}': ${missing}${expected(variant.values)}`;
  }
  const messages = errors.flatMap((issues, at) => {
    const issue = issues[0];
    if (!issue || distances[at] !== least) return [];
    const message = messageOf(options[at], issue);
    return issue.path.length
      ? [`'${issue.path.join(".").slice(0, 100)}': ${message}`]
      : [message];
  });
  return [...new Set(messages)].join(" Or ");
}

/** The message of an issue of this schema, which has to be parsed with reportInput. */
export function messageOf(schema: $ZodType | undefined, issue: Issue): string {
  const schemas = schema ? schemasAt(schema, issue.path) : [];
  const union = schemas.find((it) => known(it).type === "union");
  switch (issue.code) {
    case "unrecognized_keys":
      return `Unknown field '${issue.keys[0]!.slice(0, 50)}'.`;
    case "invalid_key":
      return `Invalid key: ${issue.issues[0]?.message ?? issue.message}`;
    case "invalid_union":
      // Without errors it names the values of the discriminator itself.
      if (issue.errors.length === 0) return issue.message;
      if (isObject(issue.input)) {
        const message = closest(union, issue.errors);
        if (message) return message;
      }
  }
  if (issue.input === undefined && issue.code.startsWith("invalid_")) {
    return `It is missing. ${expected(schemas)}`.trim();
  }
  const isLeftOut =
    issue.code === "invalid_union" ||
    issue.code === "invalid_format" ||
    isGeneric(issue.message);
  return (union && isLeftOut && expected([union])) || issue.message;
}
