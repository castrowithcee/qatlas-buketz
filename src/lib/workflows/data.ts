import { NAME } from "./schema";

/**
 * How a setting names what an earlier step knows: "<step>.<data>", for a part of an object "<step>.<data>.<field>".
 * In a text it stands as {{trigger.task.title}}, as a value as { "data": "trigger.task.title" }. A value { "text": … }
 * is a text with such places. Every other value means itself, braces in it included.
 */

export type DataPath = { stepId: string; name: string; field: string | null };

export function readDataPath(raw: unknown): DataPath | null {
  if (typeof raw !== "string") return null;
  const [stepId = "", name = "", ...rest] = raw.split(".");
  if (!NAME.test(stepId) || !NAME.test(name)) return null;
  return { stepId, name, field: rest.length > 0 ? rest.join(".") : null };
}

/** What stands in a text in turn, always a piece of text first and last. */
export type TextPart = { text: string } | { data: string };
export const textParts = (text: string): TextPart[] =>
  text
    .split(/\{\{([^{}]*)\}\}/)
    .map((part, at) => (at % 2 === 0 ? { text: part } : { data: part.trim() }));
export const dataInText = (text: string): string[] =>
  textParts(text).flatMap((part) => ("data" in part ? [part.data] : []));

/** The text with another path in the place of each of its data. */
export const mapDataInText = (
  text: string,
  map: (path: string) => string,
): string =>
  text.replace(/\{\{([^{}]*)\}\}/g, (found, data: string) => {
    const next = map(data.trim());
    return next === data.trim() ? found : `{{${next}}}`;
  });

export type WorkflowValue =
  { literal: unknown } | { data: string } | { text: string };

/** Null when it is none. No value that a field takes is an object. */
export function readValue(raw: unknown): WorkflowValue | null {
  if (raw === undefined) return null;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { literal: raw };
  }
  const [[key, value] = [], ...more] = Object.entries(raw);
  if (more.length > 0 || typeof value !== "string") return null;
  return key === "data"
    ? { data: value }
    : key === "text"
      ? { text: value }
      : null;
}
