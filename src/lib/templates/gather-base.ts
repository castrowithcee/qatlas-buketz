import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  getBase,
  getBaseDiagram,
  listBaseFields,
  listLackingBaseFields,
  resolveAllBaseOptions,
  type BaseField,
  type BaseView,
} from "@/lib/bases";
import { entryField, withLanes } from "@/lib/bases/view-options";
import { withSharedTransaction } from "@/lib/db";
import { hasOptions } from "@/lib/fields/value";
import { getSymbolForExport } from "@/lib/symbols";
import { listStoredWorkflows } from "@/lib/workflows/operations";
import {
  asText,
  comparedFields,
  dependsOn,
  namesAny,
  omittedField,
  omittedView,
  viewWithoutFixed,
  withIds,
  withReaders,
} from "./base-structure";
import { gatherApps } from "./gather-apps";
import { LEFT_OUT, type GatherRefusal } from "./gather";
import { gatherEntries } from "./gather-entries";
import type {
  AppPart,
  BasePart,
  EntriesPart,
  PartBaseField,
  PartBaseWorkflow,
  PartBaseTable,
} from "./parts";
import { TEMPLATE_MAX_FIELDS, type Omitted } from "./rules";
import { UUID } from "./shared";
import {
  carriedWorkflow,
  carryBoth,
  kindOfType,
  selectForeign,
} from "./workflows";

/**
 * Reads the structure of a whole base as the actor sees it now, whose tables, fields, options, views and workflows get
 * ids of the template, its apps, see gather-apps.ts, and on demand its entries, see gather-entries.ts. People, rights,
 * protection, history, webhooks, public shares, personal views and what is in the trash stay out. A field that depends
 * on something that the actor does not see, or that is deleted, comes as a text.
 */

type Options = NonNullable<PartBaseField["options"]>;
type StoredView = Pick<BaseView, "id" | "name" | "presentation" | "options"> & {
  tableId: string;
};
type OneTable = Pick<PartBaseTable, "id" | "name" | "description"> & {
  fields: BaseField[];
};

/** Null for a base with more fields than a template may have. */
async function selectTables(
  client: PoolClient,
  actor: Actor,
  baseId: string,
): Promise<{ tables: OneTable[]; lacking: string[] } | null> {
  const count = await client.query<{ fields: number }>(
    "SELECT count(*)::integer AS fields FROM base_field WHERE base_id = $1",
    [baseId],
  );
  if (count.rows[0]!.fields > TEMPLATE_MAX_FIELDS) return null;
  const { rows } = await client.query<Omit<OneTable, "fields">>(
    "SELECT id, name, description FROM base_table WHERE base_id = $1 ORDER BY position, id",
    [baseId],
  );
  const tables: OneTable[] = [];
  const lacking: string[] = [];
  for (const table of rows) {
    const page = await listBaseFields(actor, baseId, table.id, {
      ...{ limit: TEMPLATE_MAX_FIELDS, after: null },
    });
    // The first field stays as long as its table.
    if (!page || page.items.length === 0) continue;
    tables.push({ ...table, fields: page.items });
    lacking.push(...(await listLackingBaseFields(actor, baseId, table.id)));
  }
  return { tables, lacking };
}

async function selectOptions(
  client: PoolClient,
  baseId: string,
): Promise<Map<string, Options>> {
  const { rows } = await client.query<{ fieldId: string } & Options[number]>(
    `SELECT field_id AS "fieldId", id, name, color, icon, active FROM base_field_option
      WHERE base_id = $1 ORDER BY position, id`,
    [baseId],
  );
  return Map.groupBy(rows, ({ fieldId }) => fieldId);
}

/** Whether it leads to or reads something that the actor does not see. */
const isHidden = ({ link, lookup, formula }: BaseField) =>
  (link?.kind === "entry" && !link.target) ||
  (lookup &&
    (!lookup.aggregation ||
      (lookup.aggregation !== "count" && !lookup.target))) ||
  (formula && formula.stored === null);

function partOf(
  field: BaseField,
  options: Options,
  own: ReadonlySet<string>,
): PartBaseField {
  const { id, name, description, type, required, format } = field;
  const { link, lookup, formula, label } = field;
  const target = link?.target;
  return {
    ...{ id, name, description, type, required },
    defaultValue: (LEFT_OUT as string[]).includes(type)
      ? null
      : hasOptions(type)
        ? defaultOf(field, options)
        : field.defaultValue,
    ...(format && { format }),
    ...(hasOptions(type) && {
      options: options.map(({ id, name, color, icon, active }) => ({
        ...{ id, name, color, active },
        ...(icon && { icon }),
      })),
    }),
    ...(link && {
      link: {
        ...{ kind: link.kind, multiple: link.multiple },
        tableId: target?.tableId ?? null,
        otherId: target && own.has(target.tableId) ? target.fieldId : null,
      },
    }),
    ...(lookup?.aggregation && {
      lookup: {
        ...{ linkId: lookup.linkFieldId, aggregation: lookup.aggregation },
        fieldId: lookup.target?.fieldId ?? null,
      },
    }),
    ...(formula?.stored && { formula: formula.stored }),
    ...(label !== null && { label }),
  };
}

/** Without options that are out of use, which no field takes as a new default. */
function defaultOf(
  { defaultValue }: BaseField,
  options: Options,
): PartBaseField["defaultValue"] {
  const active = new Set(
    options.flatMap(({ id, active }) => (active ? [id] : [])),
  );
  if (!Array.isArray(defaultValue)) {
    return active.has(String(defaultValue)) ? defaultValue : null;
  }
  const kept = defaultValue.filter((id) => active.has(id));
  return kept.length > 0 ? kept : null;
}

export async function gatherBase(
  actor: Actor,
  baseId: string,
  { withEntries }: { withEntries: boolean },
): Promise<
  | {
      status: "ok";
      parts: (BasePart | AppPart | EntriesPart)[];
      omitted: Omitted[];
    }
  | GatherRefusal
> {
  return withSharedTransaction(actor, async (client) => {
    const base = await getBase(actor, baseId);
    if (!base) return { status: "not_found" as const };
    const found = await selectTables(client, actor, baseId);
    if (!found) return { status: "too_many_fields" as const };
    const options = await selectOptions(client, baseId);
    const own = new Set(found.tables.map(({ id }) => id));
    const plain = found.tables.map((table) => ({
      ...table,
      fields: table.fields.map((field) =>
        partOf(field, options.get(field.id) ?? [], own),
      ),
    }));
    const gone = withReaders(plain, [
      ...found.lacking,
      ...found.tables.flatMap(({ fields }) =>
        fields.filter(isHidden).map(({ id }) => id),
      ),
    ]);
    const omitted: Omitted[] = plain.flatMap((table) =>
      table.fields
        .filter(({ id }) => gone.has(id))
        .map((field) => omittedField(table, field)),
    );

    const ids = new Map<string, string>(
      plain
        .flatMap(({ id, fields }) => [
          id,
          ...fields.flatMap((field) => [
            field.id,
            ...(field.options ?? []).map((option) => option.id),
          ]),
        ])
        .map((id) => [id, randomUUID()]),
    );
    const entries = withEntries
      ? await gatherEntries(client, actor, baseId, plain, gone, ids)
      : { status: "ok" as const, parts: [] };
    if (entries.status !== "ok") return entries;

    const all = found.tables.flatMap(({ fields }) => fields);
    const compared = comparedFields(all);
    const inside = new Set(
      all.flatMap(({ id, link }) =>
        link?.target && own.has(link.target.tableId) ? [id] : [],
      ),
    );
    const stored = await client.query<StoredView>(
      `SELECT id, table_id AS "tableId", name, presentation, options FROM base_view
        WHERE base_id = $1 AND shared ORDER BY position, id`,
      [baseId],
    );
    const tables: PartBaseTable[] = [];
    for (const [i, { id, name, description, fields }] of plain.entries()) {
      const views = stored.rows.filter(({ tableId }) => tableId === id);
      // Without what the table has lost since.
      const now = await resolveAllBaseOptions(actor, baseId, id, views);
      tables.push({
        ...{ id, name, description },
        fields: fields.map((it) => (gone.has(it.id) ? asText(it) : it)),
        views: views.flatMap(({ id, name, presentation, options }, at) => {
          const shown = withLanes(
            now?.[at]?.options ?? options,
            found.tables[i]!.fields.map(entryField),
            presentation,
          );
          const isLost = [options, shown].some((it) => dependsOn(it, gone));
          const kept = isLost
            ? null
            : viewWithoutFixed(shown, compared, inside, ids);
          if (!kept) {
            omitted.push(omittedView(plain[i]!, { name }));
            return [];
          }
          const isBoard = presentation === "board" && !!kept.group;
          ids.set(id, randomUUID());
          return [
            {
              ...{ id, name, options: kept },
              presentation:
                presentation === "board" && !isBoard ? "table" : presentation,
            },
          ];
        }),
      });
    }

    const storedWorkflows =
      (await listStoredWorkflows(actor, { kind: "base", id: baseId })) ?? [];
    const foreign = await selectForeign(
      client,
      { kind: "base", id: baseId },
      storedWorkflows,
    );
    const workflows = storedWorkflows.flatMap(
      ({ id, ...workflow }): PartBaseWorkflow[] => {
        const kept = carryBoth(
          workflow,
          (one) =>
            namesAny(one, gone)
              ? null
              : carriedWorkflow(one, {
                  // All ids in the part are replaced at once below.
                  idOf: (it) =>
                    ids.has(it) || foreign.has(it) ? it : undefined,
                  kindOf: (field) =>
                    inside.has(field)
                      ? "entry"
                      : kindOfType(compared.get(field)?.type),
                  isTaken: (entry) => ids.has(entry),
                }),
          omitted,
        );
        if (!kept) return [];
        const own = randomUUID();
        // Only what is published can stand behind a button of an app.
        if (kept.published) ids.set(id, own);
        return [{ id: own, ...kept }];
      },
    );
    const apps = await gatherApps(client, baseId, {
      ...{ ids, gone, fields: compared, inside },
    });
    if (apps.status !== "ok") return apps;
    omitted.push(...apps.omitted);
    const diagram = await getBaseDiagram(actor, baseId);
    const linked = new Set(
      tables.flatMap(({ fields }) =>
        fields.flatMap(({ link }) => link?.tableId ?? []),
      ),
    );
    const part: BasePart = {
      ...{ kind: "base", id: baseId, parentId: null, title: base.name },
      symbol: await getSymbolForExport(actor, baseId),
      base: withIds(
        {
          ...{ description: base.description, timeZone: base.timeZone },
          ...{ tables, workflows },
          diagram: (diagram?.positions ?? []).filter(({ node }) =>
            UUID.test(node)
              ? own.has(node) || linked.has(node)
              : node !== "hidden",
          ),
        },
        ids,
      ),
    };
    return {
      status: "ok" as const,
      parts: [
        part,
        ...apps.parts.map((it) => ({ ...it, app: withIds(it.app, ids) })),
        ...entries.parts,
      ],
      omitted,
    };
  });
}
