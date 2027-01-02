import type { PoolClient } from "pg";
import { ruleOfWorkflow } from "@/lib/automations/as-workflow";
import { isId } from "@/lib/automations/rules";
import { hasOptions, type BaseFieldType } from "@/lib/fields/value";
import type { StoredWorkflow } from "@/lib/workflows/operations";
import { withReferences } from "@/lib/workflows/references";
import type { Workflow } from "@/lib/workflows/schema";
import type { PartRule, PartWorkflow } from "./parts";
import type { Omitted } from "./rules";
import { idsIn } from "./shared";

/**
 * What becomes of the workflows of a place in a template and in what is made of it. They must never do something else
 * than they did: what names a person, a day, a webhook, which stays with the original, or something that is not there
 * stays out. What is published and the draft are two workflows in that.
 */

/** What the values of a field are. entry: one of the base itself. */
export type ValueKind = "fixed" | "option" | "entry" | "plain";

export const kindOfType = (
  type: BaseFieldType | undefined,
): ValueKind | null =>
  type === undefined
    ? null
    : ["person", "created_by", "updated_by"].includes(type) ||
        ["date", "created_at", "updated_at"].includes(type)
      ? "fixed"
      : hasOptions(type)
        ? "option"
        : "plain";

const KINDS: Record<string, ValueKind> = {
  ...{ person: "fixed", date: "fixed", option: "option" },
  ...{ text: "plain", number: "plain", boolean: "plain" },
};
const DATE = /\d{4}-\d{2}-\d{2}/;

/** Null for one that would do something else. */
export const carriedWorkflow = (
  workflow: Workflow,
  {
    idOf,
    kindOf,
    isTaken = () => true,
  }: {
    /** The table, field or option for that one, undefined without one. */
    idOf: (id: string) => string | undefined;
    /** Null when the field is not known. */
    kindOf: (fieldId: string) => ValueKind | null;
    /** Whether that entry of the base comes along. */
    isTaken?: (id: string) => boolean;
  },
): Workflow | null =>
  withReferences(workflow, {
    object: (of, id) =>
      of === "webhook" ? undefined : of === "table" ? idOf(id) : id,
    field: idOf,
    person: () => undefined,
    value(value, { fieldId, type }) {
      if (value === null) return value;
      const kind =
        fieldId === null ? (KINDS[type ?? ""] ?? null) : kindOf(fieldId);
      const text = String(value);
      switch (kind) {
        case "fixed":
          return undefined;
        case "plain":
          return value;
        case "entry":
          return isTaken(text.toLowerCase()) ? value : undefined;
        default:
          // A priority is an option as well, and has no id.
          if (isId(value)) return idOf(value.toLowerCase());
          return kind === null && DATE.test(text) ? undefined : value;
      }
    },
  });

/** What is left of a workflow, with a word on each part that stays out. Null when nothing is. */
export function carryBoth(
  workflow: PartWorkflow & { hides?: StoredWorkflow["hides"] },
  carry: (workflow: Workflow) => Workflow | null,
  omitted: Omitted[],
): PartWorkflow | null {
  const { name, published, draft, hides } = workflow;
  const next = {
    name,
    published: published && !hides?.published ? carry(published) : null,
    draft: draft && !hides?.draft ? carry(draft) : null,
  };
  if (published && !next.published) omitted.push(omittedWorkflow(workflow));
  if (draft && !next.draft) omitted.push({ kind: "workflow_draft", name });
  return next.published || next.draft ? next : null;
}

/** A rule without a name is told by its trigger and its action. */
function omittedWorkflow({
  name,
  published,
}: Pick<PartWorkflow, "name" | "published">): Omitted {
  const rule = name === "" && published ? ruleOfWorkflow(published) : null;
  return rule
    ? { kind: "rule", name: ruleName(rule) }
    : { kind: "workflow", name };
}

/** What of it did not come once addCopiedWorkflow has made what it could. */
export const lostWorkflow = (
  { name, published, draft }: PartWorkflow,
  made: { id: string | null; isPublished: boolean },
): Omitted[] => [
  ...(published && !made.isPublished
    ? [omittedWorkflow({ name, published })]
    : []),
  ...(draft && made.id === null
    ? [{ kind: "workflow_draft" as const, name }]
    : []),
];

const ruleName = ({
  trigger,
  action,
}: Record<keyof PartRule, { type: string }>): string =>
  `${trigger.type}, ${action.type}`;

/**
 * Those of the tables, fields and options in the value that are in no way of this place, such as the fields of a task
 * that a base makes. Without the statuses, types and fields of a project, which its catalogs tell.
 */
export async function selectForeign(
  client: PoolClient,
  place: { kind: "project" | "base"; id: string },
  value: unknown,
): Promise<ReadonlySet<string>> {
  const ids = [...idsIn(value)];
  if (ids.length === 0) return new Set();
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM base_table WHERE id = ANY ($1::uuid[]) AND base_id <> $2
     UNION ALL SELECT id FROM base_field WHERE id = ANY ($1::uuid[]) AND base_id <> $2
     UNION ALL SELECT id FROM base_field_option WHERE id = ANY ($1::uuid[]) AND base_id <> $2
     UNION ALL SELECT f.id FROM field_definition f WHERE f.id = ANY ($1::uuid[]) AND NOT f.archived AND f.project_id <> $2
     UNION ALL SELECT o.id FROM field_option o JOIN field_definition f ON f.id = o.definition_id
                WHERE o.id = ANY ($1::uuid[]) AND NOT f.archived AND f.project_id <> $2
     UNION ALL SELECT x.id FROM (
       SELECT id FROM field_definition WHERE project_id IS NULL AND NOT archived UNION ALL SELECT id FROM task_status
       UNION ALL SELECT id FROM task_type UNION ALL SELECT id FROM label
       UNION ALL SELECT o.id FROM field_option o JOIN field_definition f ON f.id = o.definition_id
                  WHERE f.project_id IS NULL AND NOT f.archived) x
                WHERE $3 AND x.id = ANY ($1::uuid[])`,
    [ids, place.id, place.kind === "base"],
  );
  return new Set(rows.map(({ id }) => id));
}
