import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { runAtEnd, withActingAccount } from "@/lib/db";
import type { AdministrationDenied } from "@/lib/permissions";
// Not from the index of the module, which imports the fields itself.
import { recordTasks } from "@/lib/tasks/record";
import { shortIdSql } from "@/lib/tasks/short-id";
import {
  canConvert,
  CONVERSIONS,
  fieldValueText,
  planConversion,
  PREVIEW_OPTION_NAMES,
  type ConversionPlan,
  type ExistingOption,
} from "./conversion-rules";
import {
  managementDenied,
  selectField,
  withFieldTrash,
  type Field,
} from "./definitions";
import type { NameCursor } from "./index";
import { hasOptions, type FieldType, type FieldValue } from "./value";

/**
 * Changing the type of a field together with all of its values. The preview and the conversion make
 * the same plan. It covers every value, also of tasks in the trash and of objects that the actor
 * does not see, and tells about those nothing but their number. What is concealed in projects of
 * personal areas is converted as well, but not even counted.
 */

const SORT_KEY_LENGTH = 100;

export type LostValue = {
  target: "task" | "project" | "page";
  /** Of what has the value. */
  id: string;
  name: string;
  /** Of a task alone. */
  shortId: string | null;
  value: FieldValue;
  text: string;
};

export type PreviewOptions = {
  total: number;
  /** Part of total that comes only from values the preview does not show. */
  unnamed: number;
  /** The first PREVIEW_OPTION_NAMES of the others. */
  names: string[];
};

export type ConversionPreview = {
  type: FieldType;
  /** Stands for everything the preview is based on. The conversion demands it. */
  state: string;
  /** The numbers include what the actor does not see, hidden ones are that part alone. */
  values: {
    total: number;
    converted: number;
    notConvertible: number;
    hidden: number;
    hiddenNotConvertible: number;
  };
  newOptions: PreviewOptions;
  /** Inactive options of an earlier type that are chosen again, because a value has their name. */
  reactivatedOptions: PreviewOptions;
  /** Options that can no longer be chosen afterwards. */
  deactivatedOptions: number;
  defaults: {
    total: number;
    notConvertible: number;
    hidden: number;
    hiddenNotConvertible: number;
    items: {
      projectFieldId: string;
      projectId: string;
      projectName: string;
      target: "task" | "project";
      text: string;
      /** Null: not convertible, the default is removed. */
      newText: string | null;
    }[];
  };
  /** There are values at projects that the actor sees, or hidden values that may be at some. */
  withoutHistory: boolean;
};

export type ConversionDenied =
  | { status: AdministrationDenied | "archived" | "same_type" }
  /** targets: what the field can be converted to. */
  | { status: "not_convertible"; targets: readonly FieldType[] }
  /** An option would be named after a value that the actor cannot reach. An owner reaches all. */
  | { status: "hidden_options" };

async function convertible(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  to: FieldType,
): Promise<{ status: "ok"; field: Field } | ConversionDenied> {
  const field = await selectField(client, workspaceId, fieldId);
  if (!field) return { status: "not_found" };
  const denied = await managementDenied(
    client,
    actor,
    workspaceId,
    field.projectId,
  );
  if (denied) return { status: denied };
  // An archived field keeps its values as they are.
  if (field.archived) return { status: "archived" };
  if (field.type === to) return { status: "same_type" };
  return canConvert(field.type, to)
    ? { status: "ok", field }
    : { status: "not_convertible", targets: CONVERSIONS[field.type] };
}

/** What becomes of every value. Holds content of hidden objects and must not leave this file. */
async function makePlan(client: PoolClient, field: Field, to: FieldType) {
  // First: whatever changes while the rest is read makes this state outdated.
  const found = await client.query<{ state: string | null }>(
    "SELECT app.field_state($1) AS state",
    [field.id],
  );
  const stored = found.rows[0]!.state;
  if (stored === null) throw new Error("The field cannot be managed");
  const { rows: contents } = await client.query<{
    key: string;
    value: Exclude<FieldValue, null>;
    /** It only occurs where the actor must not learn of it. */
    concealed: boolean;
  }>(
    "SELECT key, value, concealed FROM app.field_contents($1) ORDER BY concealed, key",
    [field.id],
  );
  // A value in a personal area can have a deleted one. It is like one that is not active.
  const { rows: options } = await withFieldTrash(client, () =>
    client.query<ExistingOption>(
      `SELECT id, name, active FROM field_option WHERE definition_id = $1
        ORDER BY active DESC, deleted_at IS NOT NULL, position, id`,
      [field.id],
    ),
  );
  const valuesOf = (concealed: boolean) =>
    contents
      .filter((row) => row.concealed === concealed)
      .map(({ value }) => value);
  const { results, ...planned } = planConversion(
    field.type,
    to,
    valuesOf(false),
    options,
    randomUUID,
  );
  results.push(
    ...planConcealed(field.type, to, valuesOf(true), options, planned),
  );
  const entries = contents.map((content, index) => ({
    ...content,
    result: results[index]!,
  }));
  const lostKeys = entries
    .filter(({ result }) => result === null)
    .map(({ key }) => key);
  const counts = await client.query<{
    total: number;
    totalDefaults: number;
    lost: number;
    lostDefaults: number;
  }>(
    `SELECT all_objects AS total, all_defaults AS "totalDefaults", objects AS lost,
            defaults AS "lostDefaults"
       FROM app.count_field_contents($1, $2::text[])`,
    [field.id, lostKeys],
  );
  return {
    ...planned,
    ...counts.rows[0]!,
    state: createHash("sha256").update(`${to} ${stored}`).digest("hex"),
    entries,
    lostKeys,
    options,
  };
}
type Plan = Awaited<ReturnType<typeof makePlan>>;

/**
 * The same for concealed values, with the options there are after the plan for all others. A value
 * that needs one more stays empty: the option would show everybody its text.
 */
function planConcealed(
  from: FieldType,
  to: FieldType,
  values: Exclude<FieldValue, null>[],
  options: ExistingOption[],
  {
    newOptions,
    reactivatedOptions,
  }: Pick<ConversionPlan, "newOptions" | "reactivatedOptions">,
): ConversionPlan["results"] {
  const chosen = new Set(reactivatedOptions.map(({ id }) => id));
  const plan = planConversion(
    from,
    to,
    values,
    [
      ...options.map((option) => ({
        ...option,
        active: option.active || chosen.has(option.id),
      })),
      ...newOptions.map((option) => ({ ...option, active: true })),
    ],
    randomUUID,
  );
  const refused = new Set(
    [...plan.newOptions, ...plan.reactivatedOptions].map(({ name }) => name),
  );
  return plan.results.map((result) =>
    result?.option != null && refused.has(result.option) ? null : result,
  );
}

/** What the actor sees of the values and defaults, through the policies. */
async function readSeen(client: PoolClient, field: Field, plan: Plan) {
  const { rows: values } = await client.query<{
    key: string;
    total: number;
    projects: number;
  }>(
    `SELECT app.field_value_key(app.field_value_json(v)) AS key,
            count(*)::integer AS total, count(v.project_id)::integer AS projects
       FROM field_value v WHERE v.definition_id = $1 GROUP BY 1`,
    [field.id],
  );
  const { rows: defaults } = await client.query<{
    projectFieldId: string;
    projectId: string;
    projectName: string;
    target: "task" | "project";
    key: string;
  }>(
    `SELECT b.id AS "projectFieldId", p.id AS "projectId", p.name AS "projectName", b.target,
            app.field_value_key(b.default_value) AS key
       FROM project_field b JOIN project p ON p.id = b.project_id
      WHERE b.definition_id = $1 AND b.default_value IS NOT NULL
      ORDER BY lower(p.name), p.id, b.target`,
    [field.id],
  );
  const keys = new Set([...values, ...defaults].map(({ key }) => key));
  return { values, defaults, optionNames: optionNames(plan, keys) };
}

/** The names of options that values with these keys stand for. */
const optionNames = ({ entries }: Plan, keys: ReadonlySet<string>) =>
  new Set(
    entries.flatMap(({ key, result }) =>
      keys.has(key) ? (result?.option ?? []) : [],
    ),
  );

/**
 * Whether a new option would show everybody who sees the field a text that the actor cannot reach
 * itself. A task in the trash counts as reached by whoever could restore it, so an owner reaches
 * every value.
 */
async function wouldReveal(
  client: PoolClient,
  field: Field,
  plan: Plan,
  seen: ReadonlySet<string>,
): Promise<boolean> {
  const unseen = plan.newOptions.filter(({ name }) => !seen.has(name));
  if (unseen.length === 0) return false;
  const { rows } = await client.query<{ key: string }>(
    "SELECT key FROM app.trashed_field_keys($1) AS key",
    [field.id],
  );
  const trashed = optionNames(plan, new Set(rows.map(({ key }) => key)));
  return unseen.some(({ name }) => !trashed.has(name));
}

export type PreviewConversionResult =
  | {
      status: "ok";
      preview: ConversionPreview;
      /** The values the actor sees that cannot be converted, by name. */
      items: LostValue[];
      next: NameCursor | null;
    }
  | ConversionDenied;

/** What convertField would do. Writes nothing. */
export function previewConversion(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  input: { type: FieldType; limit: number; after: NameCursor | null },
): Promise<PreviewConversionResult> {
  const to = input.type;
  return withActingAccount(actor, async (client) => {
    const access = await convertible(client, actor, workspaceId, fieldId, to);
    if (access.status !== "ok") return access;
    const { field } = access;
    const plan = await makePlan(client, field, to);
    const seen = await readSeen(client, field, plan);
    if (await wouldReveal(client, field, plan, seen.optionNames)) {
      return { status: "hidden_options" as const };
    }
    const byKey = new Map(plan.entries.map((entry) => [entry.key, entry]));

    const { items, next } = await lostValues(client, field, plan, input);

    let seenTotal = 0;
    let seenLost = 0;
    for (const { key, total } of seen.values) {
      seenTotal += total;
      if (!byKey.get(key)?.result) seenLost += total;
    }
    const names = new Map(
      [...plan.options, ...plan.newOptions].map(({ id, name }) => [id, name]),
    );
    const defaultItems = seen.defaults.flatMap(({ key, ...item }) => {
      const entry = byKey.get(key);
      if (!entry) return [];
      return {
        ...item,
        text: fieldValueText(field.type, entry.value, names),
        newText: entry.result && fieldValueText(to, entry.result.value, names),
      };
    });
    const previewOptions = (options: { name: string }[]): PreviewOptions => {
      const named = options.filter(({ name }) => seen.optionNames.has(name));
      return {
        total: options.length,
        unnamed: options.length - named.length,
        names: named.slice(0, PREVIEW_OPTION_NAMES).map(({ name }) => name),
      };
    };
    // Something may have changed since the plan. Its state is outdated then, the numbers stay sane.
    const rest = (all: number, visible: number) => Math.max(0, all - visible);
    const hidden = rest(plan.total, seenTotal);
    return {
      status: "ok" as const,
      preview: {
        type: to,
        state: plan.state,
        values: {
          total: plan.total,
          converted: rest(plan.total, plan.lost),
          notConvertible: plan.lost,
          hidden,
          hiddenNotConvertible: rest(plan.lost, seenLost),
        },
        newOptions: previewOptions(plan.newOptions),
        reactivatedOptions: previewOptions(plan.reactivatedOptions),
        deactivatedOptions: hasOptions(to)
          ? 0
          : plan.options.filter(({ active }) => active).length,
        defaults: {
          total: plan.totalDefaults,
          notConvertible: plan.lostDefaults,
          hidden: rest(plan.totalDefaults, defaultItems.length),
          hiddenNotConvertible: rest(
            plan.lostDefaults,
            defaultItems.filter(({ newText }) => newText === null).length,
          ),
          items: defaultItems,
        },
        withoutHistory:
          hidden > 0 || seen.values.some(({ projects }) => projects > 0),
      },
      items,
      next,
    };
  });
}

async function lostValues(
  client: PoolClient,
  field: Field,
  { lostKeys, options }: Plan,
  { limit, after }: { limit: number; after: NameCursor | null },
): Promise<{ items: LostValue[]; next: NameCursor | null }> {
  if (lostKeys.length === 0) return { items: [], next: null };
  const names = new Map(options.map(({ id, name }) => [id, name]));
  const { rows } = await client.query<
    Omit<LostValue, "text" | "value"> & {
      value: Exclude<FieldValue, null>;
      sortKey: string;
    }
  >(
    `SELECT * FROM (
       SELECT CASE WHEN v.task_id IS NOT NULL THEN 'task' WHEN v.page_id IS NOT NULL THEN 'page'
                   ELSE 'project' END AS target,
              COALESCE(t.id, g.id, p.id) AS id, COALESCE(t.title, g.title, p.name) AS name,
              CASE WHEN t.id IS NOT NULL THEN ${shortIdSql("t.id")} END AS "shortId",
              app.field_value_json(v) AS value,
              left(lower(COALESCE(t.title, g.title, p.name)), ${SORT_KEY_LENGTH}) AS "sortKey"
         FROM field_value v
         LEFT JOIN task t ON t.id = v.task_id
         LEFT JOIN page g ON g.id = v.page_id
         LEFT JOIN project p ON p.id = v.project_id
        WHERE v.definition_id = $1
          AND app.field_value_key(app.field_value_json(v)) = ANY ($2::text[])) o
      WHERE $3::text IS NULL OR (o."sortKey", o.id) > ($3::text, $4::uuid)
      ORDER BY o."sortKey", o.id
      LIMIT $5`,
    [field.id, lostKeys, after?.name ?? null, after?.id ?? null, limit + 1],
  );
  const page = rows.slice(0, limit);
  const last = rows.length > limit ? page.at(-1) : undefined;
  return {
    items: page.map(({ target, id, name, shortId, value }) => ({
      target,
      id,
      name,
      shortId,
      value,
      text: fieldValueText(field.type, value, names),
    })),
    next: last ? { name: last.sortKey, id: last.id } : null,
  };
}

export type ConvertFieldResult =
  | { status: "converted"; field: Field; converted: number; emptied: number }
  /** Something changed since the preview with this state. */
  | { status: "outdated" }
  /** Values would be emptied, and the call does not name exactly their number. */
  | { status: "unconfirmed" }
  | ConversionDenied;

type Changed = { id: string; version: number };

/**
 * Converts the field, its values and its default values, all or nothing. state is that of the
 * preview, emptied the number of values that are lost with it, hidden ones included.
 */
export function convertField(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  input: { type: FieldType; state: string; emptied?: number },
): Promise<ConvertFieldResult> {
  const to = input.type;
  return withActingAccount(actor, async (client) => {
    const before = await convertible(client, actor, workspaceId, fieldId, to);
    if (before.status !== "ok") return before;
    await client.query("SELECT app.lock_field_conversion($1)", [
      before.field.id,
    ]);
    // Again: another conversion may have ended until the locks were free.
    const access = await convertible(client, actor, workspaceId, fieldId, to);
    if (access.status !== "ok") return access;
    const plan = await makePlan(client, access.field, to);
    const seen = await readSeen(client, access.field, plan);
    if (await wouldReveal(client, access.field, plan, seen.optionNames)) {
      return { status: "hidden_options" as const };
    }
    if (plan.state !== input.state) return { status: "outdated" as const };
    const emptied = plan.lost;
    if ((input.emptied ?? 0) !== emptied) {
      return { status: "unconfirmed" as const };
    }

    const options: Changed[] = [];
    if (plan.newOptions.length > 0) {
      const added = await client.query<Changed>(
        `INSERT INTO field_option (id, workspace_id, definition_id, name, color, position)
         SELECT n.id, $1::uuid, $2::uuid, n.name, 'gray',
                COALESCE((SELECT max(o.position) FROM field_option o WHERE o.definition_id = $2::uuid), 0) + n.number
           FROM unnest($3::uuid[], $4::text[]) WITH ORDINALITY AS n (id, name, number)
         RETURNING id, version`,
        [
          workspaceId,
          fieldId,
          plan.newOptions.map(({ id }) => id),
          plan.newOptions.map(({ name }) => name),
        ],
      );
      options.push(...added.rows);
    }
    const done = await client.query<{
      changed: {
        tasks: string[];
        projects: Changed[];
        pages: (Changed & { placeId: string })[];
        projectFields: (Changed & { projectId: string })[];
      };
    }>("SELECT app.convert_field($1, $2, $3::jsonb) AS changed", [
      fieldId,
      to,
      JSON.stringify(
        plan.entries.map(({ key, result }) => ({
          key,
          value: result && result.value,
        })),
      ),
    ]);
    const switched = await withFieldTrash(client, () =>
      client.query<Changed>(
        hasOptions(to)
          ? `UPDATE field_option SET active = true, deleted_at = NULL, kept_in = NULL
              WHERE definition_id = $1 AND id = ANY ($2::uuid[]) RETURNING id, version`
          : `UPDATE field_option SET active = false
              WHERE definition_id = $1 AND active AND id <> ALL ($2::uuid[]) RETURNING id, version`,
        [fieldId, plan.reactivatedOptions.map(({ id }) => id)],
      ),
    );
    options.push(...switched.rows);
    const field = (await selectField(client, workspaceId, fieldId))!;

    const { tasks, projects, pages, projectFields } = done.rows[0]!.changed;
    await recordTasks(client, tasks);
    const own = { projectId: field.projectId };
    const changes = [
      { ...field, type: "field_definition" },
      ...options.map((row) => ({ ...row, ...own, type: "field_option" })),
      ...projectFields.map((row) => ({ ...row, type: "project_field" })),
      ...projects.map((row) => ({
        ...row,
        projectId: row.id,
        type: "project",
      })),
      ...pages.map(({ placeId, ...row }) => ({
        ...row,
        projectId: placeId,
        type: "page",
      })),
    ];
    await runAtEnd(client, async () => {
      await client.query(
        `SELECT app.record_change($1, c."projectId", c.type, c.id, 'upsert', c.version)
           FROM jsonb_to_recordset($2::jsonb) AS c (type text, id uuid, "projectId" uuid, version integer)`,
        [workspaceId, JSON.stringify(changes)],
      );
    });
    return {
      status: "converted" as const,
      field,
      converted: plan.total - emptied,
      emptied,
    };
  });
}
