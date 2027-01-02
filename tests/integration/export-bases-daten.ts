import { randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  createBaseApp,
  getBaseAppDraft,
  publishBaseApp,
  saveBaseAppDraft,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import { createBaseAutomation } from "@/lib/automations";
import {
  addBaseComment,
  attachEntryFile,
  changeBaseView,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  createBaseView,
  deleteBaseComment,
  deleteBaseEntry,
  deleteBaseField,
  deleteBaseTable,
  getBaseEntry,
  getBaseField,
  getBaseTable,
  listBaseFields,
} from "@/lib/bases";
import { createBlockId } from "@/lib/pages/format/ids";
import { createWorkflow } from "@/lib/workflows/operations";
import type { Workflow } from "@/lib/workflows/schema";
import { createApiTokenValue } from "@/lib/tokens/token";
import { psql, psqlSession } from "./stack";

// The base that the tests of its export download: every kind of object, more entries than a page of the export and
// links to places that not everybody sees. A test file mocks "@/lib/db" with psql-db.ts, so the operations run against
// the runtime role. Whatever the reader must not learn of has SECRET in its name.

const run = randomBytes(4).toString("hex");
export const SECRET = "Verborgen";
export const names = [
  "manager", // of the base and of every place it links to
  "reader", // reads the base and the open project, nothing else
  "colleague", // reads the base, only its own view is for nobody else
  "plain", // member of the workspace without a role in the base
  "outsider", // manages a base of another workspace
  "stranger", // of no workspace
  // Of the large base as well, each of whom loses something while it downloads.
  "loser", // the base
  "revoked", // its token
  "mover", // the open project, which has nothing to do with the base
  "demoted", // the right to manage it
] as const;
export type Name = (typeof names)[number];
export const ids = Object.fromEntries(
  names.map((n) => [n, randomUUID()]),
) as Record<Name, string>;
/** The last three are tokens of the manager. */
export const tokenNames = [...names, "readOnly", "narrow", "project"] as const;
export type Who = (typeof tokenNames)[number];
export const tokens = Object.fromEntries(
  tokenNames.map((n) => [n, { id: randomUUID(), ...createApiTokenValue() }]),
) as Record<Who, { id: string } & ReturnType<typeof createApiTokenValue>>;
export const ws = { own: randomUUID(), other: randomUUID() };
export const place = {
  base: "",
  store: "", // the other base
  large: "", // for what happens during a download
  foreign: "",
  open: randomUUID(),
  hidden: randomUUID(),
};
/** More than a page of the export has. */
export const MANY = 1100;
export const COMMENTS = 130;
/** Random text, so that the archive is larger than all buffers between the database and a reader that pauses. */
export const LARGE_ENTRIES = 4000;
const LARGE_TEXTS = 300;
/** A secret in the address of a webhook, as many chats have one. */
export const HOOK = "https://hooks.example.test/services/abc?token=geheim";

export const sql = (text: string) => psql("postgres", text);
export const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
export const actor = (n: Name): Actor => ({ accountId: ids[n] });
const manager = actor("manager");
export function done<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) {
  if (result.status !== status) throw new Error(JSON.stringify(result));
  return result as Extract<T, { status: S }>;
}
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const member = (at: string, kind: "base" | "project", n: Name, key: string) =>
  `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${at}', '${ws.own}', '${kind}', '${ids[n]}', ${role(key)});`;

/** What is in the base, by a short name. */
/** No rule, and not published. */
export const workflow = (projectId: string | null): Workflow => ({
  version: 1,
  steps: [
    {
      ...{ id: "start", type: "entry.created" },
      settings: { tableId: id.devices },
    },
    {
      id: "known",
      type: "flow.if",
      settings: {
        match: "all",
        conditions: [
          { data: "start.entry.name", comparison: "ne", values: [null] },
        ],
      },
    },
    {
      id: "check",
      type: "task.create",
      settings: { projectId, title: "{{start.entry.name}} prüfen" },
    },
    {
      id: "tell",
      type: "notification.send",
      settings: { to: ids.colleague, about: "check.task" },
    },
  ],
  connections: [
    { from: "start", outlet: "next", to: "known" },
    { from: "known", outlet: "met", to: "check" },
    { from: "check", outlet: "next", to: "tell" },
  ],
});
export const id = {} as Record<
  | "devices"
  | "rooms"
  | "name"
  | "room"
  | "roomName"
  | "size"
  | "sizes"
  | "store"
  | "stored"
  | "storedText"
  | "tasks"
  | "price"
  | "amount"
  | "total"
  | "told"
  | "live"
  | "due"
  | "done"
  | "state"
  | "new"
  | "old"
  | "tags"
  | "red"
  | "blue"
  | "who"
  | "note"
  | "files"
  | "made"
  | "button"
  | "drill"
  | "saw"
  | "cellar"
  | "shelf"
  | "secretShelf"
  | "openTask"
  | "secretTask"
  | "privateTask"
  | "page"
  | "sharedView"
  | "ownView"
  | "colleagueView"
  | "rule"
  | "secretRule"
  | "workflow"
  | "webhook"
  | "app"
  | "draftApp"
  | "comment"
  | "goneComment"
  | "goneEntry"
  | "goneField"
  | "goneTable"
  | "large"
  | "largeName"
  | "last",
  string
>;
export const file = {} as Record<
  "manual" | "photo" | "secret" | "blocked",
  string
>;

const createTable = async (base: string, name: string) => {
  const { table } = done(
    await createBaseTable(manager, base, { name }),
    "created",
  );
  const fields = await listBaseFields(manager, base, table.id, {
    limit: 1,
    after: null,
  });
  return { table: table.id, name: fields!.items[0]!.id };
};
const addField =
  (base: string, table: string) =>
  async (input: Parameters<typeof createBaseField>[3]) =>
    done(await createBaseField(manager, base, table, input), "created").field
      .id;
export async function addEntry(
  base: string,
  table: string,
  values: Record<string, unknown>,
  description?: string,
): Promise<string> {
  const result = await createBaseEntry(manager, base, table, {
    values: values as never,
    description,
  });
  if (!("entry" in result)) throw new Error(JSON.stringify(result));
  return result.entry.id;
}

export async function setUp(
  /** Puts a file into a place, given as the segment of its address. */
  upload: (
    name: string,
    at: string,
    content: string | Uint8Array<ArrayBuffer>,
  ) => Promise<string>,
  virus: string,
): Promise<void> {
  const inside = names.filter((n) => n !== "outsider" && n !== "stranger");
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-basexport-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Basexport 1 ${run}'), ('${ws.other}', 'Basexport 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${inside.map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${place.open}', '${ws.own}', 'Offen'), ('${place.hidden}', '${ws.own}', '${SECRET}es Projekt');
${member(place.open, "project", "manager", "project_manager")}
${member(place.hidden, "project", "manager", "project_manager")}
${member(place.open, "project", "reader", "project_viewer")}`);

  const newBase = async (n: Name, workspace: string, name: string) =>
    done(await createBase(actor(n), workspace, { name }), "created").base.id;
  place.base = await newBase("manager", ws.own, "Geräte/Halle 1");
  place.store = await newBase("manager", ws.own, `${SECRET}es Lager`);
  place.large = await newBase("manager", ws.own, "Groß");
  place.foreign = await newBase("outsider", ws.other, "Fremd");
  admin(
    [
      member(place.base, "base", "reader", "project_viewer"),
      member(place.base, "base", "colleague", "project_viewer"),
      ...(["loser", "revoked", "mover"] as const).map((n) =>
        member(place.large, "base", n, "project_viewer"),
      ),
      member(place.open, "project", "mover", "project_viewer"),
      member(place.large, "base", "demoted", "project_manager"),
    ].join("\n"),
  );
  const row = (n: Who) => {
    const { hash, displayPrefix } = tokens[n];
    const account = names.find((one) => one === n) ?? "manager";
    const reach = { narrow: place.base, project: place.open }[n as string];
    const scope = reach
      ? `ARRAY[]::uuid[], ARRAY['${reach}']::uuid[]`
      : "NULL, NULL";
    return `('${tokens[n].id}', '${ids[account]}', '${n}', '${hash}', '${displayPrefix}', ${n === "readOnly"}, ${scope})`;
  };
  admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${tokenNames.map(row).join(",")};`);

  const task = (title: string, project: string) => {
    const made = randomUUID();
    admin(`BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${made}', '${project}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT '${made}', '${ws.own}', '${title}', id FROM app.task_status WHERE workspace_id = '${ws.own}' AND is_default_done;
COMMIT;`);
    return made;
  };
  id.openTask = task("Prüfen", place.open);
  id.secretTask = task(`${SECRET}e Aufgabe`, place.hidden);

  const shelves = await createTable(place.store, `${SECRET}e Regale`);
  const kind = await addField(
    place.store,
    shelves.table,
  )({
    name: `${SECRET}e Art`,
    type: "text",
  });
  id.shelf = await addEntry(place.store, shelves.table, {
    [shelves.name]: `${SECRET}es Regal`,
    [kind]: `${SECRET}er Wert`,
  });

  const large = await createTable(place.large, "Groß");
  [id.large, id.largeName] = [large.table, large.name];
  id.last = randomUUID();
  admin(`INSERT INTO app.base_entry_with_trash (id, workspace_id, base_id, table_id, doc, position, created_by, updated_by)
  SELECT CASE WHEN s = ${LARGE_ENTRIES} THEN '${id.last}'::uuid ELSE gen_random_uuid() END,
         '${ws.own}', '${place.large}', '${id.large}',
         jsonb_build_object('${id.largeName}', CASE WHEN s = ${LARGE_ENTRIES} THEN 'Der letzte' ELSE
           (SELECT string_agg(md5(random()::text || s || t), '') FROM generate_series(1, ${LARGE_TEXTS}) t) END),
         s, '${ids.manager}', '${ids.manager}' FROM generate_series(1, ${LARGE_ENTRIES}) s;`);

  const { base } = place;
  const rooms = await createTable(base, "Räume");
  const devices = await createTable(base, "Geräte: alle");
  [id.rooms, id.roomName] = [rooms.table, rooms.name];
  [id.devices, id.name] = [devices.table, devices.name];
  const add = addField(base, id.devices);
  id.size = await addField(
    base,
    id.rooms,
  )({
    name: "Fläche",
    type: "number",
    format: { kind: "percent" },
  });
  id.room = await add({
    name: "Raum",
    type: "link",
    link: { kind: "entry", tableId: id.rooms, multiple: false },
  });
  id.sizes = await add({
    name: "Fläche des Raums",
    type: "lookup",
    lookup: { linkFieldId: id.room, aggregation: "sum", fieldId: id.size },
  });
  id.store = await add({
    name: "Regal",
    type: "link",
    link: { kind: "entry", tableId: shelves.table, multiple: true },
  });
  id.stored = await add({
    name: "Art des Regals",
    type: "lookup",
    lookup: { linkFieldId: id.store, aggregation: "list", fieldId: kind },
  });
  id.tasks = await add({
    name: "Aufgaben",
    type: "link",
    link: { kind: "task", multiple: true },
  });
  id.price = await add({
    name: "Preis",
    type: "number",
    format: { kind: "currency", currency: "EUR" },
    required: false,
  });
  id.amount = await add({ name: "Menge", type: "number", defaultValue: 1 });
  id.total = await add({
    name: "Gesamt",
    type: "formula",
    formula: "Preis * Menge",
  });
  id.told = await add({
    name: "Hinweis",
    type: "formula",
    formula: 'Name & " mit " & Aufgaben',
  });
  id.live = await add({
    name: "Fällig heute",
    type: "formula",
    formula: "TODAY()",
  });
  id.due = await add({ name: "Fällig", type: "date" });
  id.done = await add({ name: "Geprüft", type: "checkbox" });
  id.state = await add({ name: "Zustand", type: "single_select" });
  id.tags = await add({ name: "Farben", type: "multi_select" });
  const option = async (fieldId: string, name: string) =>
    done(
      await createBaseFieldOption(manager, base, id.devices, fieldId, {
        name,
        color: "blue",
      }),
      "created",
    ).option.id;
  id.new = await option(id.state, "Neu");
  id.old = await option(id.state, "Alt|Gebraucht");
  id.red = await option(id.tags, "Rot");
  id.blue = await option(id.tags, "Blau");
  id.who = await add({ name: "Zuständig", type: "person" });
  id.note = await add({ name: "Notiz", type: "long_text" });
  id.files = await add({ name: "Bilder", type: "file" });
  id.made = await add({ name: "Angelegt von", type: "created_by" });
  id.button = await add({ name: "Prüfen", type: "button", label: "Los" });

  file.manual = await upload("anleitung.txt", `bases/${base}`, "Anleitung");
  file.photo = await upload("bild.txt", `bases/${base}`, "Bild");
  file.blocked = await upload("böse.txt", `bases/${base}`, virus);
  file.secret = await upload(
    `${SECRET}.txt`,
    `bases/${place.store}`,
    `${SECRET}er Inhalt`,
  );

  id.cellar = await addEntry(base, id.rooms, {
    [id.roomName]: "Keller",
    [id.size]: 12.5,
  });
  id.drill = await addEntry(
    base,
    id.devices,
    {
      ...{ [id.name]: "=HYPERLINK(1)", [id.room]: [id.cellar] },
      ...{ [id.store]: [id.shelf], [id.tasks]: [id.openTask, id.secretTask] },
      ...{ [id.price]: -1234.5, [id.amount]: 2, [id.due]: "2026-03-04" },
      ...{ [id.done]: true, [id.state]: id.old, [id.tags]: [id.red, id.blue] },
      ...{ [id.who]: ids.colleague, [id.note]: 'Zeile 1\n"Zeile 2"; 3' },
      [id.files]: [file.photo, file.secret],
    },
    [
      "# Bohrer",
      `:ref[Prüfen]{task="${id.openTask}"} und :ref[${SECRET}]{task="${id.secretTask}"}`,
      `Bleibt: https://example.test/a`,
    ].join("\n\n"),
  );
  id.saw = await addEntry(base, id.devices, { [id.name]: "Säge" });
  const drill = { baseId: base, tableId: id.devices, entryId: id.drill };
  for (const one of [file.manual, file.secret, file.blocked]) {
    done(await attachEntryFile(manager, drill, one), "attached");
  }
  const comment = async (body: string) =>
    done(await addBaseComment(manager, drill, body), "created").comment;
  id.comment = (
    await comment(`Siehe :ref[${SECRET}]{task="${id.secretTask}"}, +1`)
  ).id;
  const gone = await comment("Zurückgenommen");
  id.goneComment = gone.id;
  done(
    await deleteBaseComment(manager, drill, gone.id, gone.version),
    "deleted",
  );

  // Many of them, as an import would write them.
  admin(`INSERT INTO app.base_entry_with_trash (workspace_id, base_id, table_id, doc, position, created_by, updated_by)
  SELECT '${ws.own}', '${base}', '${id.rooms}', jsonb_build_object('${id.roomName}', 'Raum ' || s, '${id.size}', s),
         100000 + s, '${ids.manager}', '${ids.manager}' FROM generate_series(1, ${MANY}) s;
INSERT INTO app.base_comment (entry_id, base_id, workspace_id, created_by, body)
  SELECT id, base_id, workspace_id, '${ids.colleague}', 'Zum Raum'
    FROM app.base_entry WHERE table_id = '${id.rooms}' ORDER BY position DESC LIMIT ${COMMENTS};`);

  const view = async (
    n: Name,
    name: string,
    options: object,
    shared = false,
  ) => {
    const made = done(
      await createBaseView(actor(n), base, id.devices, {
        ...{ name, presentation: shared ? "gallery" : "table", options },
      }),
      "created",
    ).view;
    if (shared) {
      done(
        await changeBaseView(actor(n), base, id.devices, made.id, {
          ...{ version: made.version, shared },
        }),
        "changed",
      );
    }
    return made.id;
  };
  id.sharedView = await view(
    "manager",
    "Mit Regal",
    {
      filter: {
        match: "any",
        conditions: [
          { fieldId: id.tasks, comparison: "eq", values: [id.secretTask] },
          { fieldId: id.tasks, comparison: "eq", values: [id.openTask] },
          { fieldId: id.who, comparison: "eq", values: [ids.colleague] },
        ],
      },
    },
    true,
  );
  id.ownView = await view("manager", "Eigene des Managers", {});
  id.colleagueView = await view("colleague", "Eigene der Kollegin", {});

  id.webhook = randomUUID();
  admin(`INSERT INTO app.webhook (id, workspace_id, base_id, account_id, url, events, secret)
  VALUES ('${id.webhook}', '${ws.own}', '${base}', '${ids.manager}', '${HOOK}', '{entry.created}', 'verschlüsselt');`);
  const rule = async (
    action: Parameters<typeof createBaseAutomation>[2]["action"],
  ) =>
    done(
      await createBaseAutomation(manager, base, {
        trigger: { type: "entry.created", tableId: id.devices },
        action,
      }),
      "created",
    ).automation.id;
  id.rule = await rule({ type: "notify", accountId: ids.colleague });
  id.secretRule = await rule({
    ...{ type: "create_task", projectId: place.hidden, title: "{Name} prüfen" },
  });
  id.workflow = done(
    await createWorkflow(
      manager,
      { kind: "base", id: base },
      { name: "Ausgabe prüfen", document: workflow(place.hidden) },
    ),
    "created",
  ).workflow.id;

  const document = (text: string): AppDocument => ({
    version: 1,
    pages: [
      {
        ...{ id: createBlockId(), name: "Start", kind: "free" },
        blocks: [
          {
            ...{ id: createBlockId(), x: 0, y: 0, w: 6, h: 6, type: "view" },
            viewId: id.sharedView,
          },
          {
            ...{ id: createBlockId(), x: 6, y: 0, w: 6, h: 2, type: "text" },
            text,
          },
        ],
      },
    ],
  });
  const app = async (name: string, text: string) =>
    done(
      await createBaseApp(manager, base, { name, document: document(text) }),
      "created",
    ).app.id;
  id.app = await app("Ausgabe", "Fassung 1");
  done(
    await publishBaseApp(manager, base, id.app, { version: 1 }),
    "published",
  );
  const { draft } = done(await getBaseAppDraft(manager, base, id.app), "ok");
  done(
    await saveBaseAppDraft(manager, base, id.app, {
      ...{ version: draft.version, document: document("Nur ein Entwurf") },
    }),
    "saved",
  );
  id.draftApp = await app("Unveröffentlicht", "Noch nichts");

  id.goneEntry = await addEntry(base, id.devices, { [id.name]: "Gelöscht 1" });
  const entry = await getBaseEntry(manager, base, id.devices, id.goneEntry);
  done(
    await deleteBaseEntry(
      ...([manager, base, id.devices, id.goneEntry, entry!.version] as const),
    ),
    "deleted",
  );
  id.goneField = await add({ name: "Gelöschtes Feld", type: "text" });
  const field = await getBaseField(manager, base, id.devices, id.goneField);
  done(
    await deleteBaseField(
      ...([manager, base, id.devices, id.goneField, field!.version] as const),
    ),
    "deleted",
  );
  id.goneTable = (await createTable(base, "Gelöschte Tabelle")).table;
  const table = await getBaseTable(manager, base, id.goneTable);
  done(
    await deleteBaseTable(manager, base, id.goneTable, table!.version),
    "deleted",
  );
}

export const tearDown = () => {
  const accounts = names.map((n) => `'${ids[n]}'`).join(",");
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${accounts});
DELETE FROM app.file_finding WHERE workspace_id = '${ws.own}';
INSERT INTO app.job (type) VALUES ('files.cleanup');`);
};
