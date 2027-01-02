import { isId } from "@/lib/automations/rules";
import { WORKFLOW_DIRECTORY } from "./areas";
import { mapDataInText, readDataPath, readValue } from "./data";
import { isPlain, type Directory, type Setting } from "./directory";
import type { Workflow, WorkflowStep } from "./schema";

/**
 * A workflow with other ids in the place of those that it names, for one that goes somewhere else. Where it names
 * something follows from the directory, so a step of any area takes part. Without database access.
 */

/** What a value is for. type: a plain type of the directory, null for a field that somebody added or when unknown. */
export type ValueOf = { fieldId: string | null; type: string | null };

/** Each tells what stands there from now on, undefined when nothing can: the workflow would do something else then. */
export type References = {
  /** of: what the directory says that the id is one of, such as "project". */
  object: (of: string, id: string) => string | undefined;
  /** A field that somebody added. */
  field: (id: string) => string | undefined;
  person: (id: string) => string | undefined;
  /** Never for a list, but for each of its values. */
  value: (value: unknown, of: ValueOf) => unknown;
};

const ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
const UNKNOWN: ValueOf = { fieldId: null, type: null };

/** Null when one of them has nothing to stand there, and when an id is where the directory knows nothing of it. */
export function withReferences(
  workflow: Workflow,
  references: References,
  directory: Directory = WORKFLOW_DIRECTORY,
): Workflow | null {
  let isComplete = true;
  const or = <T>(next: T | undefined, former: T): T => {
    isComplete &&= next !== undefined;
    return next === undefined ? former : next;
  };
  const byId = new Map(workflow.steps.map((step) => [step.id, step]));
  const objects = directory.areas.flatMap((area) => area.objects ?? []);

  const fieldIn = (text: string) =>
    text.replace(ID, (id) => or(references.field(id.toLowerCase()), id));
  /** Something unfinished, which only stays when it names nothing. */
  const asIs = (raw: unknown) => {
    if (JSON.stringify(raw ?? null).match(ID)) isComplete = false;
    return raw;
  };

  const dataAt = (raw: string) => {
    const path = readDataPath(raw);
    const source = path && byId.get(path.stepId);
    const data =
      source &&
      directory.step(source.type)?.data.find((one) => one.name === path.name);
    return { path, data };
  };
  const pathOf = (raw: string): string => {
    const { path } = dataAt(raw);
    return path?.field
      ? `${path.stepId}.${path.name}.${fieldIn(path.field)}`
      : raw;
  };
  const named = (type: string | undefined): ValueOf => ({
    fieldId: null,
    type: type !== undefined && type !== "value" && isPlain(type) ? type : null,
  });
  /** What the values are that something is compared with. */
  const valueAt = (raw: unknown): ValueOf => {
    if (typeof raw !== "string") return UNKNOWN;
    const { path, data } = dataAt(raw);
    if (!path || !data || data.itemOf) return UNKNOWN;
    if (path.field === null) return named(data.type);
    const id = path.field.match(ID)?.[0];
    return id
      ? { fieldId: id.toLowerCase(), type: null }
      : named(
          directory
            .object(data.type)
            ?.fields.find(({ name }) => name === path.field)?.type,
        );
  };
  /** One of the fields that every object of its type has. */
  const fixed = (name: unknown): ValueOf =>
    named(
      objects
        .flatMap(({ fields }) => fields)
        .find((field) => field.name === name)?.type,
    );

  const valueIn = (raw: unknown, of: ValueOf): unknown => {
    const value = readValue(raw);
    if (!value) return asIs(raw);
    if ("data" in value) return { data: pathOf(value.data) };
    if ("text" in value) return { text: mapDataInText(value.text, pathOf) };
    const next = (one: unknown) => or(references.value(one, of), one);
    return Array.isArray(value.literal)
      ? value.literal.map(next)
      : next(value.literal);
  };
  const valuesIn = (all: unknown, of: (one: object) => ValueOf) =>
    Array.isArray(all)
      ? all.map((one: unknown) =>
          typeof one === "object" &&
          one !== null &&
          "values" in one &&
          Array.isArray(one.values)
            ? {
                ...one,
                ...("data" in one && {
                  data:
                    typeof one.data === "string"
                      ? pathOf(one.data)
                      : asIs(one.data),
                }),
                values: one.values.map((value) => valueIn(value, of(one))),
              }
            : asIs(one),
        )
      : asIs(all);

  const settingOf = (
    setting: Setting,
    raw: unknown,
    { type, settings }: WorkflowStep,
  ): unknown => {
    switch (setting.kind) {
      case "text":
        return typeof raw === "string" ? mapDataInText(raw, pathOf) : asIs(raw);
      case "choice":
        return asIs(raw);
      case "id":
        return isId(raw)
          ? or(references.object(setting.of, raw.toLowerCase()), raw)
          : asIs(raw);
      case "field":
        return typeof raw === "string" ? fieldIn(raw) : asIs(raw);
      case "value": {
        const { of, field } = setting;
        const name = of === undefined ? field : settings[of];
        const isField = directory
          .step(type)
          ?.settings.some((one) => one.name === of && one.kind === "field");
        const id = isField && String(name).match(ID)?.[0];
        return valueIn(
          raw,
          id ? { fieldId: id.toLowerCase(), type: null } : fixed(name),
        );
      }
      case "person": {
        const value = readValue(raw);
        return value && "literal" in value && isId(value.literal)
          ? or(references.person(value.literal), value.literal)
          : value && "data" in value
            ? { data: pathOf(value.data) }
            : asIs(raw);
      }
      case "data":
        return typeof raw === "string" ? pathOf(raw) : asIs(raw);
      case "conditions":
        return valuesIn(raw, (one) =>
          valueAt((one as { data?: unknown }).data),
        );
      case "cases":
        return valuesIn(raw, () => valueAt(settings[setting.of]));
      case "time": {
        const value = readValue(raw);
        return value && "data" in value
          ? { data: pathOf(value.data) }
          : asIs(raw);
      }
    }
  };

  const steps = workflow.steps.map((step) => {
    const known = directory.step(step.type)?.settings ?? [];
    return {
      ...step,
      settings: Object.fromEntries(
        Object.entries(step.settings).map(([name, raw]) => {
          const setting = known.find((one) => one.name === name);
          return [name, setting ? settingOf(setting, raw, step) : asIs(raw)];
        }),
      ),
    };
  });
  return isComplete ? { ...workflow, steps } : null;
}
