import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  holdTable,
  loadRules,
  writeEntries,
  type WriteBaseEntryResult,
} from "@/lib/bases/entries";
import { MAX_PAGE_FORMS, type BaseProtection } from "@/lib/bases/rules";
import {
  changingBase,
  PROTECTION,
  UUID,
  type Refused,
} from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  checkWritable,
  lockWritable,
  type Access,
  type Locked,
} from "@/lib/pages/content-write";
import { recordChange } from "@/lib/sync";
import { todayIn } from "@/lib/tasks/calendar-days";
import { formLooks } from "./draft";
import { drawnBlocks } from "./draft-shape";
import { checkForm } from "./forms";
import {
  APP_FORMAT_VERSION,
  EMPTY_APP,
  findGaps,
  formSettingsSchema,
  refusedGaps,
  withoutGaps,
  type AppDocument,
  type AppGap,
  type FormSettings,
} from "./format";
import { loadAppSource } from "./source";
import type { OpenAppBlock } from "./use";

/**
 * Forms made for one place on a page. Who reads, makes and changes one is as for the views of such a place, see
 * lib/bases/page-views.ts, and whoever may edit the base sends it. What a form asks for is judged by the server like in
 * an app: only its fields can be filled in, and its fixed values are written along.
 */

export type BasePageForm = {
  id: string;
  baseId: string;
  tableId: string;
  /** False when it came with a copied block: changing it makes a new one for this page. */
  ofPage: boolean;
  settings: FormSettings;
  version: number;
};

/** As whoever fills it in gets it, without a word about fixed values. */
export type OpenPageForm = Pick<
  Extract<OpenAppBlock, { type: "form" }>,
  "title" | "thanks" | "fields" | "closed"
>;

/** Null when the actor does not see the base. */
async function selectForm(
  client: PoolClient,
  pageId: string,
  formId: string,
): Promise<BasePageForm | null> {
  if (!UUID.test(formId)) return null;
  const { rows } = await client.query<BasePageForm>(
    `SELECT id, base_id AS "baseId", table_id AS "tableId", COALESCE(page_id = $2, false) AS "ofPage",
            settings, version
       FROM base_page_form WHERE id = $1`,
    [formId, pageId],
  );
  return rows[0] ?? null;
}

/** An app that is this form alone, so that it is judged and drawn as the forms of apps are. */
const asApp = (tableId: string, settings: FormSettings): AppDocument => ({
  version: APP_FORMAT_VERSION,
  pages: [
    {
      id: "page",
      name: "page",
      kind: "free",
      blocks: [
        {
          id: "form",
          x: 0,
          y: 0,
          w: 1,
          h: 1,
          type: "form",
          tableId,
          ...settings,
        },
      ],
    },
  ],
});

/** What the actor can fill in now, null when nothing of it is left or a fixed value does not fit any more. */
async function drawForm(
  client: PoolClient,
  {
    baseId,
    tableId,
    settings,
  }: Pick<BasePageForm, "baseId" | "tableId" | "settings">,
): Promise<{ form: OpenPageForm | null; gaps: AppGap[] }> {
  const document = asApp(tableId, settings);
  const source = await loadAppSource(client, baseId, null, [document]);
  const gaps = findGaps(document, source);
  const kept = withoutGaps({ app: document, views: {} }, gaps);
  const looks = await formLooks(
    client,
    settings.fields.map(({ fieldId }) => fieldId),
  );
  const [drawn] = drawnBlocks(
    { document, kept, source },
    document.pages[0]!,
    (id) => looks.get(id)!,
  );
  if (drawn?.block.type !== "form") return { form: null, gaps };
  const { title, thanks, fields, closed } = drawn.block;
  return { form: { title, thanks, fields, closed }, gaps };
}

const seesPage = async (client: PoolClient, pageId: string) =>
  (await client.query("SELECT 1 FROM page WHERE id = $1", [pageId]))
    .rowCount === 1;

/** As it opens for the actor on the page. Null when it does not see the page or the base. */
export async function resolveBasePageForm(
  actor: Actor,
  pageId: string,
  formId: string,
): Promise<
  ({ stored: BasePageForm } & Awaited<ReturnType<typeof drawForm>>) | null
> {
  if (!UUID.test(pageId)) return null;
  return withActingAccount(actor, async (client) => {
    if (!(await seesPage(client, pageId))) return null;
    const stored = await selectForm(client, pageId, formId);
    return stored && { stored, ...(await drawForm(client, stored)) };
  });
}

type Refusal =
  | Exclude<Access | Locked, { status: "ok" }>
  | { status: "unknown_table" | "too_many" }
  /** gaps: what the table does not offer, none when the shape is wrong. */
  | { status: "invalid_settings"; gaps: AppGap[] };

export type CreateBasePageFormResult =
  { status: "created"; form: BasePageForm } | Refusal;

/** Only who sees the base learns of it, and nothing of the page. */
const record = (client: PoolClient, workspaceId: string, form: BasePageForm) =>
  recordChange(client, {
    workspaceId,
    projectId: form.baseId,
    objectType: "base_page_form",
    objectId: form.id,
    kind: "upsert",
    version: form.version,
  });

/** New settings are taken only when the table offers all that they name, besides what the stored ones name already. */
async function checkSettings(
  client: PoolClient,
  baseId: string,
  tableId: string,
  input: unknown,
  stored?: FormSettings,
): Promise<{ status: "ok"; settings: FormSettings } | Refusal> {
  const parsed = formSettingsSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid_settings", gaps: [] };
  const next = asApp(tableId, parsed.data);
  const before = stored ? asApp(tableId, stored) : EMPTY_APP;
  const source = await loadAppSource(client, baseId, null, [next, before]);
  if (!source.tables.has(tableId)) return { status: "unknown_table" };
  const gaps = refusedGaps(next, before, source);
  return gaps.length > 0
    ? { status: "invalid_settings", gaps }
    : { status: "ok", settings: parsed.data };
}

async function insertForm(
  client: PoolClient,
  pageId: string,
  workspaceId: string,
  input: Pick<BasePageForm, "baseId" | "tableId" | "settings">,
): Promise<CreateBasePageFormResult> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `base_page_form:${pageId.toLowerCase()}`,
  ]);
  const { rows } = await client.query<{ count: number }>(
    "SELECT app.count_base_page_forms($1) AS count",
    [pageId],
  );
  if (rows[0]!.count >= MAX_PAGE_FORMS) return { status: "too_many" };
  const id = randomUUID();
  await client.query(
    `INSERT INTO base_page_form (id, workspace_id, base_id, table_id, page_id, settings)
     SELECT $1::uuid, t.workspace_id, t.base_id, t.id, $4::uuid, $5::jsonb
       FROM base_table t WHERE t.id = $2 AND t.base_id = $3 AND t.workspace_id = $6`,
    [
      id,
      input.tableId,
      input.baseId,
      pageId,
      JSON.stringify(input.settings),
      workspaceId,
    ],
  );
  const form = await selectForm(client, pageId, id);
  // Gone meanwhile, or in another workspace.
  if (!form) return { status: "unknown_table" };
  await record(client, workspaceId, form);
  return { status: "created", form };
}

/** Makes a form for one place on the page, whose block then names it. */
export async function createBasePageForm(
  actor: Actor,
  pageId: string,
  input: { baseId: string; tableId: string; settings: unknown },
): Promise<CreateBasePageFormResult> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  return withActingAccount<CreateBasePageFormResult>(actor, async (client) => {
    const page = await lockWritable(client, pageId);
    if (page.status !== "ok") return page;
    const [baseId, tableId] = [input.baseId, input.tableId].map((id) =>
      id.toLowerCase(),
    ) as [string, string];
    if (!UUID.test(baseId) || !UUID.test(tableId)) {
      return { status: "unknown_table" };
    }
    const checked = await checkSettings(
      client,
      baseId,
      tableId,
      input.settings,
    );
    if (checked.status !== "ok") return checked;
    const { settings } = checked;
    return insertForm(client, pageId, page.workspaceId, {
      baseId,
      tableId,
      settings,
    });
  });
}

export type ChangeBasePageFormResult =
  | { status: "changed"; form: BasePageForm }
  /** created: the form is that of another page, so there is a new one, which the block has to name. */
  | CreateBasePageFormResult
  | VersionConflict;

export async function changeBasePageForm(
  actor: Actor,
  pageId: string,
  formId: string,
  change: { version: number; settings: unknown },
): Promise<ChangeBasePageFormResult> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  return withActingAccount<ChangeBasePageFormResult>(actor, async (client) => {
    const page = await lockWritable(client, pageId);
    if (page.status !== "ok") return page;
    const form = await selectForm(client, pageId, formId);
    if (!form) return { status: "not_found" };
    const { baseId, tableId, ofPage } = form;
    if (ofPage) {
      const conflict = await lockVersion(
        client,
        "base_page_form",
        form.id,
        change.version,
      );
      if (conflict) return conflict;
    } else if (form.version !== change.version) {
      return { status: "version_conflict", currentVersion: form.version };
    }
    const checked = await checkSettings(
      client,
      baseId,
      tableId,
      change.settings,
      form.settings,
    );
    if (checked.status !== "ok") return checked;
    const { settings } = checked;
    if (!ofPage) {
      return insertForm(client, pageId, page.workspaceId, {
        baseId,
        tableId,
        settings,
      });
    }
    await client.query(
      "UPDATE base_page_form SET settings = $2::jsonb WHERE id = $1",
      [form.id, JSON.stringify(settings)],
    );
    const changed = await selectForm(client, pageId, form.id);
    if (!changed) return { status: "not_found" };
    if (changed.version !== change.version) {
      await record(client, page.workspaceId, changed);
    }
    return { status: "changed", form: changed };
  });
}

/** What a block with a form shows whoever reads the page. */
export type ShownForm = {
  base: {
    id: string;
    workspaceId: string;
    name: string;
    protection: BaseProtection;
  };
  /** Null for a form or table that is gone, and for one of which nothing is left. */
  form: OpenPageForm | null;
  table: { id: string; name: string } | null;
  /** Null when there is none. */
  version: number | null;
  gaps: AppGap[];
  /** Whether the actor may send it. */
  canSend: boolean;
  /** Whether it may change it for the page. */
  canChange: boolean;
};

/** It gives no access: null when the actor does not see the base, whether it exists or not. */
export async function resolveShownForm(
  actor: Actor,
  pageId: string,
  { baseId, formId }: { baseId: string; formId: string },
): Promise<ShownForm | null> {
  if (!UUID.test(baseId)) return null;
  return withActingAccount(actor, async (client) => {
    const bases = await client.query<ShownForm["base"] & { canSend: boolean }>(
      `SELECT b.id, b.workspace_id AS "workspaceId", b.name, ${PROTECTION} AS protection,
              b.archived_at IS NULL AND app.base_refusal(b.id) IS NULL
                AND app.has_place_permission(b.id, 'project.edit') AS "canSend"
         FROM base b WHERE b.id = $1`,
      [baseId],
    );
    const row = bases.rows[0];
    if (!row) return null;
    const { canSend, ...base } = row;
    const page = UUID.test(pageId) ? await checkWritable(client, pageId) : null;
    const canChange = page?.status === "ok";
    const stored = await selectForm(client, pageId, formId);
    const rest = { base, canSend, canChange };
    if (stored?.baseId !== base.id) {
      return { ...rest, form: null, table: null, version: null, gaps: [] };
    }
    const tables = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM base_table WHERE id = $1",
      [stored.tableId],
    );
    return {
      ...rest,
      ...(await drawForm(client, stored)),
      table: tables.rows[0] ?? null,
      version: stored.version,
    };
  });
}

export type SendBasePageFormResult =
  | { status: "sent" }
  | Refused
  /** Of a field that was sent, or of one that the form asks for. */
  | Extract<WriteBaseEntryResult, { status: "invalid_value" }>
  /** The table takes no entry of this form, whatever is filled in. */
  | { status: "unavailable" };

/** Adds an entry with the values by field id and with what the form itself says. */
export function sendBasePageForm(
  actor: Actor,
  pageId: string,
  formId: string,
  values: Record<string, unknown>,
): Promise<SendBasePageFormResult> {
  if (!UUID.test(pageId)) return Promise.resolve({ status: "not_found" });
  return changingBase<SendBasePageFormResult>(actor, async (client) => {
    if (!(await seesPage(client, pageId))) return { status: "not_found" };
    const found = await selectForm(client, pageId, formId);
    if (!found) return { status: "not_found" };
    const { baseId, tableId } = found;
    // From here on neither the rights nor the fields change.
    const table = await holdTable(client, baseId, tableId);
    if (table.status !== "ok") return table;
    const stored = await selectForm(client, pageId, formId);
    if (!stored) return { status: "not_found" };
    const { form } = await drawForm(client, stored);
    if (!form) return { status: "unavailable" };
    const zone = await client.query<{ timeZone: string }>(
      `SELECT time_zone AS "timeZone" FROM base WHERE id = $1`,
      [baseId],
    );
    const today = todayIn(zone.rows[0]!.timeZone);
    const asked = new Map(
      form.fields.map(({ fieldId, required }) => [fieldId, required ?? false]),
    );
    const rules = await loadRules(client, table.workspaceId, tableId, []);
    const checked = checkForm(
      {
        fields: Array.from(rules.fields.values(), (field) => ({
          ...field,
          asked: asked.get(field.id) ?? null,
        })),
        options: Object.fromEntries(
          Array.from(rules.optionIds, ([id, ids]) => [id, [...ids]]),
        ),
        accounts: [...rules.accountIds],
        presets: Object.fromEntries(
          (stored.settings.presets ?? []).map((preset) => [
            preset.fieldId,
            "computed" in preset ? today : preset.value,
          ]),
        ),
      },
      values,
      actor.accountId.toLowerCase(),
    );
    if (checked.status !== "ok") return checked;
    const result = await writeEntries(client, baseId, tableId, [
      { values: { ...checked.values, ...checked.links } },
    ]);
    if (result.status !== "written") return result;
    const written = result.results[0]!;
    if ("id" in written) return { status: "sent" };
    if (written.status === "invalid_value") return written;
    throw new Error(`The entry of a form was refused: ${written.status}`);
  });
}
