import type { PlaceKind } from "@/lib/permissions";
import { NEXT, type WorkflowStep } from "./schema";

/**
 * What workflows can be made of. Each area of the app lists its own triggers and steps, areas.ts puts them together, and
 * everything else goes by what is listed. An area is plain data: the API tells it, and an editor makes its forms from
 * it. What people read is in src/i18n/messages under the same names.
 */

/** Of what a step knows: a plain value, or an object that an area describes. "value" stands for any plain one. */
export const PLAIN_TYPES = [
  "text",
  "number",
  "boolean",
  "date",
  "person",
  "option",
  "value",
] as const;
export const isPlain = (type: string) =>
  (PLAIN_TYPES as readonly string[]).includes(type);

export type Typed = {
  type: string;
  /** Several of them. */
  list?: true;
};

export type Setting = { name: string; optional?: true } & (
  | /** With places for data of earlier steps. */ {
      kind: "text";
      maxLength: number;
    }
  | { kind: "choice"; choices: readonly string[] }
  /** The id of an object of the app. */
  | { kind: "id"; of: string }
  /** One of names, or byId followed by the id of a field. */
  | {
      kind: "field";
      /** The setting that tells whose field it is, without it one of the place. */
      of?: string;
      names?: readonly string[];
      byId: string;
      /** Which fields can be chosen. */
      fits: string;
    }
  /** What a field takes: the one that the setting `of` names, or `field`. */
  | { kind: "value"; of?: string; field?: string }
  /** An account, by its id or from the data of an earlier step. */
  | { kind: "person" }
  /** Data of an earlier step: a plain value, with objects one of these, or any for an empty list. */
  | { kind: "data"; objects?: readonly string[]; list?: true }
  | { kind: "conditions" }
  /** The values of `of` that lead to an outlet of their own each. */
  | { kind: "cases"; of: string }
  /** How long, or a date from the data of an earlier step. */
  | { kind: "time" }
);

export type StepData = Typed & {
  name: string;
  /** In place of type "value": one of what the data that this setting names is a list of. */
  itemOf?: string;
  /** Known only on the way from this outlet. */
  outlet?: string;
};

/** With `casesOf` one for each case of that setting. */
export type Outlet = { name: string } | { casesOf: string };

export type StepType = {
  type: string;
  kind: "trigger" | "control" | "action";
  /** The kinds of places whose workflows can have it. */
  places: readonly PlaceKind[];
  settings: readonly Setting[];
  outlets: readonly Outlet[];
  /** What later steps can use. */
  data: readonly StepData[];
};

/** Something with fields of its own, such as a task. */
export type ObjectType = {
  type: string;
  fields: readonly (Typed & { name: string })[];
  /** What stands before the id of a field that somebody added. */
  byId?: string;
};

export type WorkflowArea = {
  area: string;
  objects?: readonly ObjectType[];
  steps: readonly StepType[];
};

export const EVERYWHERE: readonly PlaceKind[] = [
  "project",
  "base",
  "teamspace",
  "personal",
];
export const ONE_WAY: readonly Outlet[] = [{ name: NEXT }];

export type Directory = {
  areas: readonly WorkflowArea[];
  step: (type: string) => StepType | undefined;
  object: (type: string) => ObjectType | undefined;
};

export function createDirectory(areas: readonly WorkflowArea[]): Directory {
  const byType = <T extends { type: string }>(all: T[]) => {
    const types = new Map(all.map((one) => [one.type, one]));
    if (types.size < all.length) throw new Error("A type is listed twice");
    return types;
  };
  const steps = byType(areas.flatMap((area) => area.steps));
  const objects = byType(areas.flatMap((area) => area.objects ?? []));
  return {
    areas,
    step: (type) => steps.get(type),
    object: (type) => objects.get(type),
  };
}

/** The outlets of a step as it is set up. */
export const outletsOf = (
  { outlets }: StepType,
  { settings }: WorkflowStep,
): string[] =>
  outlets.flatMap((outlet) => {
    if ("name" in outlet) return [outlet.name];
    const cases = settings[outlet.casesOf];
    return Array.isArray(cases)
      ? cases.flatMap((one: { outlet?: unknown } | null) =>
          typeof one?.outlet === "string" ? [one.outlet] : [],
        )
      : [];
  });
