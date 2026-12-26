import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeBasePageForm,
  createBasePageForm,
  listFormTables,
  resolveBasePageForm,
  resolveShownForm,
  sendBasePageForm,
  type BasePageForm,
} from "@/lib/apps";
import type { FormSettings } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import {
  createBaseAutomation,
  getButtonRun,
  pressButton,
} from "@/lib/automations";
import {
  deleteBaseTable,
  getBaseEntry,
  listBaseButtons,
  previewBaseTableDeletion,
  resolveShownButton,
  searchEntriesByName,
} from "@/lib/bases";
import { getPagesShowingBase } from "@/lib/links";
import { createApiTokenValue } from "@/lib/tokens/token";
import { got, type Table } from "./bases-papierkorb-daten";
import {
  addEntry,
  addField,
  newTable,
  newTeamBase,
} from "./bases-persoenlich-daten";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  setUp,
  sql,
  status,
  tearDown,
  team,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { waitFor } from "./stack";

// Forms and buttons of a base on a page. The page lies in the teamspace of the team. The member manages the base and
// edits the page, the friend and the guest edit the base and read the page, the admin only reads both, and the
// colleague edits the page without seeing the base.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const member = actor("member");
const guest = actor("guest");
const SECRET = `Vorgabe${run}`;
const TITLE = `Bestellung${run}`;
const FIELD = `Nummer${run}`;
const NOT_FOUND = { status: "not_found" };
const UNSEEN = ["colleague", "outsider", "instance"] as const;

let base: string;
let orders: Table;
let wines: Table;
const field = {} as Record<
  "count" | "who" | "wine" | "hint" | "usual" | "note" | "seen" | "press",
  string
>;
let riesling: string;
let page: string;
let form: BasePageForm;

const settings = (more: Partial<FormSettings> = {}): FormSettings => ({
  ...{ title: TITLE, thanks: "Eingetragen." },
  fields: [
    { fieldId: orders.name, required: true },
    { fieldId: field.count },
    { fieldId: field.who },
    { fieldId: field.wine },
  ],
  presets: [{ fieldId: field.hint, value: SECRET }],
  ...more,
});
const make = (who: Actor = member, at = page, more?: Partial<FormSettings>) =>
  createBasePageForm(who, at, {
    ...{ baseId: base, tableId: orders.id, settings: settings(more) },
  });
const show = (who: Actor, formId = form.id, at = page, baseId = base) =>
  resolveShownForm(who, at, { baseId, formId });
const fill = (
  who: Actor,
  values: Record<string, unknown>,
  formId = form.id,
  at = page,
) => sendBasePageForm(who, at, formId, values);
const count = () =>
  sql(
    `SELECT count(*) FROM app.base_entry_with_trash WHERE table_id = '${orders.id}'`,
  );
const stored = (name: string) =>
  JSON.parse(
    sql(
      `SELECT COALESCE(json_agg(json_build_object('id', id, 'by', created_by, 'doc', doc)), '[]') FROM app.base_entry WHERE table_id = '${orders.id}' AND doc->>'${orders.name}' = '${name}'`,
    ),
  ) as { id: string; by: string; doc: Record<string, unknown> }[];
const formBlock = (id = form.id) => `::form[x]{base="${base}" form="${id}"}`;
const buttonBlock = () =>
  `::button[Anstoßen]{base="${base}" field="${field.press}" entry="${riesling}"}`;
async function addPage(title: string, content: string) {
  const { id } = await ok(
    call(
      "member",
      "POST",
      `/teamspaces/${team.teamspace}/pages`,
      newPage(title, content),
    ),
    201,
  );
  return id;
}
const contentOf = async (who: Name, format: string, at = page) => {
  const response = await call(
    who,
    "GET",
    `/pages/${at}/content?format=${format}`,
  );
  expect(response.status).toBe(200);
  return response.text();
};
const newToken = (columns: string, values: string) => {
  const token = createApiTokenValue();
  const tokenId = sql(
    `INSERT INTO app.api_token (user_id, name, token_hash, prefix, ${columns}) VALUES ('${ids.member}', 't', '${token.hash}', '${token.displayPrefix}', ${values}) RETURNING id`,
  );
  return { token: token.token, actor: { ...member, tokenId } };
};

beforeAll(async () => {
  setUp();
  base = await newTeamBase(member, `Lager${run}`);
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.friend}', ${role("project_editor")}),
  ('${base}', '${ws.own}', 'base', '${ids.guest}', ${role("project_editor")}),
  ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")}),
  ('${team.teamspace}', '${ws.own}', 'teamspace', '${ids.friend}', ${role("project_viewer")}),
  ('${team.teamspace}', '${ws.own}', 'teamspace', '${ids.guest}', ${role("project_viewer")});`);
  wines = await newTable(member, base, "Weine");
  orders = await newTable(member, base, "Bestellungen");
  admin(
    `UPDATE app.base_field_with_trash SET name = '${FIELD}' WHERE id = '${orders.name}';`,
  );
  const add = async (
    key: keyof typeof field,
    input: Omit<Parameters<typeof addField>[2], "name">,
    table = orders,
  ) => {
    const made = await addField(member, table, {
      ...{ name: `Feld ${key}`, ...input },
    });
    field[key] = made.id;
  };
  await add("count", { type: "number", defaultValue: 6 });
  await add("who", { type: "person" });
  await add("wine", {
    type: "link",
    link: { kind: "entry", tableId: wines.id, multiple: true },
  });
  await add("hint", { type: "text" });
  await add("usual", { type: "text", defaultValue: "Aus der Tabelle" });
  await add("note", { type: "text" });
  await add("seen", { type: "text" }, wines);
  await add("press", { type: "button", label: "Los" }, wines);
  riesling = await addEntry(member, wines, { [wines.name]: "Riesling" });
  got(
    await createBaseAutomation(member, base, {
      trigger: {
        ...{ type: "entry.button_pressed", tableId: wines.id },
        fieldId: field.press,
      },
      action: { type: "set_field", fieldId: field.seen, value: "Regel" },
    }),
    "created",
  );
  page = await addPage("Bestellen", "Davor");
  form = got(await make(), "created").form;
  const shown = await call("member", "GET", `/pages/${page}/content`);
  await ok(
    call(
      "member",
      "PUT",
      `/pages/${page}/content`,
      `Davor\n\n${formBlock()}\n\n${buttonBlock()}`,
      {
        "Content-Type": "text/markdown",
        "If-Match": shown.headers.get("etag")!,
      },
    ),
  );
});
afterAll(tearDown);

describe("a form of a page", () => {
  it("is made and changed by who may edit the page and sees the base", async () => {
    for (const [who, refused] of [
      ["colleague", "unknown_table"],
      ["friend", "forbidden"],
      ["guest", "forbidden"],
      ["admin", "forbidden"],
      ["outsider", "not_found"],
      ["instance", "not_found"],
    ] as const) {
      expect(await make(actor(who)), who).toEqual({ status: refused });
      expect(
        await changeBasePageForm(actor(who), page, form.id, {
          ...{ version: form.version, settings: settings() },
        }),
        who,
      ).toEqual({ status: who === "colleague" ? "not_found" : refused });
      // Behind the operation row level security says the same.
      expect(
        acting(
          who,
          `INSERT INTO app.base_page_form (workspace_id, base_id, table_id, page_id, settings)
  VALUES ('${ws.own}', '${base}', '${orders.id}', '${page}', '{}');`,
        ),
        who,
      ).toContain("row-level security");
      expect(
        acting(
          who,
          `UPDATE app.base_page_form SET settings = '{}' WHERE id = '${form.id}' RETURNING 'written';`,
        ),
        who,
      ).not.toContain("written");
    }
    const readOnly = newToken("read_only", "true");
    const at = `/pages/${page}/base-forms`;
    const body = { baseId: base, tableId: orders.id, settings: settings() };
    expect(await status(call(readOnly, "POST", at, body))).toBe(403);
    const inBase = newToken(
      "workspace_ids, project_ids",
      `'{}', ARRAY['${base}']::uuid[]`,
    );
    expect(await make(inBase.actor)).toEqual(NOT_FOUND);
    expect(await fill(inBase.actor, { [orders.name]: "Nie" })).toEqual(
      NOT_FOUND,
    );
    const sent = { values: { [orders.name]: "Nie" } };
    expect(
      await status(
        call(readOnly, "POST", `${at}/${form.id}/submissions`, sent),
      ),
    ).toBe(403);
  });

  it("names only what the table offers", async () => {
    for (const fields of [
      [{ fieldId: randomUUID() }],
      [{ fieldId: wines.name }],
      [{ fieldId: orders.name }, { fieldId: orders.name }],
    ]) {
      expect(await make(member, page, { fields })).toMatchObject({
        status: "invalid_settings",
      });
    }
    const foreign = await createBasePageForm(member, page, {
      ...{ baseId: base, tableId: randomUUID(), settings: settings() },
    });
    expect(foreign).toEqual({ status: "unknown_table" });
    expect((await listFormTables(member, base))!.map(({ id }) => id)).toEqual([
      wines.id,
      orders.id,
    ]);
    for (const who of UNSEEN) {
      expect(await listFormTables(actor(who), base), who).toBeNull();
      expect(await listBaseButtons(actor(who), base), who).toBeNull();
      expect(
        await searchEntriesByName(actor(who), base, wines.id, ""),
        who,
      ).toBeNull();
    }
  });

  it("tells who does not see the base nothing of it, on no way the page is read", async () => {
    for (const who of UNSEEN) {
      expect(await show(actor(who)), who).toBeNull();
      expect(await show(actor(who), form.id, page, randomUUID())).toBeNull();
      expect(await resolveBasePageForm(actor(who), page, form.id)).toBeNull();
      expect(await fill(actor(who), { [orders.name]: "Nie" }), who).toEqual(
        NOT_FOUND,
      );
    }
    for (const format of ["markdown", "html", "json"]) {
      const text = await contentOf("colleague", format);
      for (const secret of [TITLE, FIELD, SECRET, `Lager${run}`, "Riesling"]) {
        expect(text, format).not.toContain(secret);
      }
      // Not even to who sees the base: the page names the form and nothing of it.
      expect(await contentOf("member", format)).not.toContain(SECRET);
    }
    const html = await contentOf("colleague", "html");
    expect(html).toContain("Keine Berechtigung");
    for (const id of [base, form.id, field.press, riesling]) {
      expect(html).not.toContain(id);
    }
  });

  it("is only shown to who reads the base, and says nothing of what it writes along", async () => {
    const seen = (await show(actor("admin")))!;
    expect(seen).toMatchObject({
      ...{ canSend: false, canChange: false, table: { id: orders.id } },
      form: { title: TITLE, thanks: "Eingetragen." },
    });
    expect(JSON.stringify(seen)).not.toContain(SECRET);
    expect(await fill(actor("admin"), { [orders.name]: "Nie" })).toEqual({
      status: "forbidden",
    });
    expect(await show(actor("friend"))).toMatchObject({
      ...{ canSend: true, canChange: false },
    });
    expect(await show(member)).toMatchObject({
      ...{ canSend: true, canChange: true, gaps: [] },
    });
  });
});

describe("sending it", () => {
  it("adds an entry with the fixed values and the defaults of the table", async () => {
    for (const who of ["guest", "friend"] as const) {
      const name = `Von ${who}`;
      expect(
        await fill(actor(who), {
          ...{ [orders.name]: name, [field.who]: ids[who] },
          [field.wine]: [riesling],
        }),
        who,
      ).toEqual({ status: "sent" });
      const [entry, ...more] = stored(name);
      expect(more).toEqual([]);
      expect(entry).toMatchObject({
        by: ids[who],
        doc: {
          ...{ [field.who]: ids[who], [field.count]: 6 },
          ...{ [field.hint]: SECRET, [field.usual]: "Aus der Tabelle" },
        },
      });
      const { values } = (await getBaseEntry(
        ...([member, base, orders.id, entry!.id] as const),
      ))!;
      expect(values[field.wine]).toEqual([riesling]);
    }
  });

  it("refuses every field that is not asked for, and other people", async () => {
    const before = count();
    for (const fieldId of [
      ...[field.hint, field.usual, field.note, wines.name, randomUUID()],
      "__proto__",
    ]) {
      expect(
        await fill(guest, { [orders.name]: "Fremd", [fieldId]: "x" }),
        fieldId,
      ).toEqual({
        ...{ status: "invalid_value", fieldId },
        message: "Not a field of this form.",
      });
    }
    for (const values of [
      {},
      { [orders.name]: " " },
      { [orders.name]: "a", [field.who]: ids.friend },
      { [orders.name]: "a", [field.wine]: [randomUUID()] },
    ]) {
      expect(await fill(guest, values)).toMatchObject({
        status: "invalid_value",
      });
    }
    expect(count()).toBe(before);
  });

  it("adds nothing more when the same request comes again", async () => {
    const path = `/pages/${page}/base-forms/${form.id}/submissions`;
    const key = { "Idempotency-Key": randomUUID() };
    const body = { values: { [orders.name]: "Doppelt" } };
    const send = () => call("guest", "POST", path, body, key);
    // At once, and again after the answer.
    const both = await Promise.all([send(), send()]);
    expect(both.map((it) => it.status)).toContain(204);
    await ok(send(), 204);
    expect(stored("Doppelt")).toHaveLength(1);
    expect(await status(call("admin", "POST", path, body))).toBe(403);
    expect(await status(call("colleague", "POST", path, body))).toBe(404);
    expect(await status(call("outsider", "POST", path, body))).toBe(404);
  });

  it("takes nothing while the table demands a field that nobody is asked for", async () => {
    const demand = (required: boolean) =>
      admin(
        `UPDATE app.base_field_with_trash SET required = ${required} WHERE id = '${field.note}';`,
      );
    const before = count();
    demand(true);
    try {
      const shown = (await show(member))!;
      expect(shown.form).toMatchObject({ closed: true });
      expect(shown.gaps).toEqual([
        expect.objectContaining({ part: "required", id: field.note }),
      ]);
      expect((await fill(guest, { [orders.name]: "a" })).status).not.toBe(
        "sent",
      );
      expect(count()).toBe(before);
    } finally {
      demand(false);
    }
    expect((await show(member))!.form).not.toHaveProperty("closed", true);
  });
});

describe("on other pages", () => {
  it("makes a form of its own when a copied one is changed", async () => {
    const copy = await addPage("Kopie", formBlock());
    const { stored: seen } = (await resolveBasePageForm(
      ...([member, copy, form.id] as const),
    ))!;
    expect(seen).toMatchObject({ id: form.id, ofPage: false });
    const changed = await changeBasePageForm(member, copy, form.id, {
      ...{ version: form.version, settings: settings({ title: "Anders" }) },
    });
    const { form: own } = got(changed, "created");
    expect(own).toMatchObject({ ofPage: true, settings: { title: "Anders" } });
    expect(own.id).not.toBe(form.id);
    expect((await show(member))!.form!.title).toBe(TITLE);
    expect((await show(member))!.version).toBe(form.version);
  });

  it("changes on its version, and never on a locked page", async () => {
    const change = (version: number) =>
      changeBasePageForm(member, page, form.id, {
        ...{ version, settings: settings({ thanks: "Danke." }) },
      });
    form = got(await change(form.version), "changed").form;
    expect(await change(form.version - 1)).toEqual({
      ...{ status: "version_conflict", currentVersion: form.version },
    });
    const protect = (protection: string) =>
      ok(call("member", "PUT", `/pages/${page}/protection`, { protection }));
    await protect("locked");
    try {
      expect(await change(form.version)).toEqual({ status: "locked" });
      expect(await make()).toEqual({ status: "locked" });
      expect(await show(member)).toMatchObject({
        ...{ canSend: true, canChange: false },
      });
      // The base is not locked with the page.
      expect(await fill(guest, { [orders.name]: "Trotzdem" })).toEqual({
        status: "sent",
      });
    } finally {
      await protect("none");
    }
  });

  it("takes nothing while the base is locked, and says so", async () => {
    const protect = (protection: string) =>
      ok(call("member", "PUT", `/bases/${base}/protection`, { protection }));
    const path = `/pages/${page}/base-forms/${form.id}/submissions`;
    const body = { values: { [orders.name]: "Gesperrt" } };
    await protect("locked");
    try {
      expect(await show(guest)).toMatchObject({
        ...{ base: { protection: "locked" }, canSend: false },
      });
      expect(await fill(guest, body.values)).toEqual({ status: "locked" });
      expect(await status(call("guest", "POST", path, body))).toBe(409);
      expect(stored("Gesperrt")).toEqual([]);
    } finally {
      await protect("none");
    }
    expect(await show(guest)).toMatchObject({ canSend: true });
  });

  it("is told where the base is used and what a deletion of its table touches", async () => {
    const other = await addPage("Nur Knopf", buttonBlock());
    const used = await waitFor(
      async () => (await getPagesShowingBase(member, base))!.entries,
      (entries) => entries.some(({ id }) => id === other),
      60_000,
      500,
    );
    expect(used.map(({ id }) => id)).toEqual(
      expect.arrayContaining([page, other]),
    );
    const touched = async (table: string) =>
      JSON.stringify(
        got(await previewBaseTableDeletion(member, base, table), "ok").shownOn,
      );
    expect(await touched(wines.id)).toContain(other);
    expect(await touched(orders.id)).toContain(page);
    expect(await touched(orders.id)).not.toContain(other);
  });
});

describe("a button of a page", () => {
  const at = () => ({ baseId: base, fieldId: field.press, entryId: riesling });

  it("shows its entry to who sees the base, and is pressed by who edits it", async () => {
    for (const who of UNSEEN) {
      expect(await resolveShownButton(actor(who), at()), who).toBeNull();
    }
    expect(await resolveShownButton(actor("admin"), at())).toMatchObject({
      ...{ canPress: false, usable: true, tableId: wines.id },
      entry: { id: riesling, name: "Riesling" },
    });
    expect(await resolveShownButton(guest, at())).toMatchObject({
      canPress: true,
    });
    expect(
      await resolveShownButton(guest, { ...at(), entryId: randomUUID() }),
    ).toMatchObject({ entry: null });
    expect(
      await resolveShownButton(guest, { ...at(), fieldId: field.seen }),
    ).toMatchObject({ tableId: null, entry: null });
    expect(await listBaseButtons(member, base)).toEqual([
      {
        ...{ fieldId: field.press, label: "Los", usable: true },
        ...{ tableId: wines.id, tableName: "Weine" },
      },
    ]);
    expect(
      (await searchEntriesByName(member, base, wines.id, "ries"))!.hits,
    ).toEqual([expect.objectContaining({ id: riesling })]);

    const button = { ...at(), tableId: wines.id };
    expect((await pressButton(actor("admin"), button)).status).toBe(
      "forbidden",
    );
    const { run } = got(await pressButton(guest, button), "pressed");
    await waitFor(
      () => getButtonRun(guest, button, run.id),
      (found) => found?.status !== "waiting",
      30_000,
      200,
    );
    const { values } = (await getBaseEntry(member, base, wines.id, riesling))!;
    expect(values[field.seen]).toBe("Regel");
  });
});

describe("a table that goes away", () => {
  it("leaves nothing to fill in, and only says so", async () => {
    const version = Number(
      sql(
        `SELECT version FROM app.base_table_with_trash WHERE id = '${orders.id}'`,
      ),
    );
    got(await deleteBaseTable(member, base, orders.id, version), "deleted");
    expect(await show(member)).toMatchObject({
      ...{ form: null, table: null, canChange: true },
    });
    expect(await fill(guest, { [orders.name]: "Nie" })).toEqual(NOT_FOUND);
    expect(await contentOf("member", "markdown")).toContain(form.id);
  });
});
