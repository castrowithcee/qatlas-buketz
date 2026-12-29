import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStorageKey } from "@/lib/storage/key";
import {
  acting,
  admin,
  call,
  enter,
  get,
  ids,
  ok,
  place,
  post,
  refusal,
  role,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Who,
} from "./ort-loeschen-daten";
import { waitFor } from "./stack";

// Values of custom fields at pages through the API. plain is a guest who only reads, leaver ends with its account.

type Value = string | number | boolean | string[] | null;
type Values = Record<string, Value>;
type Page = {
  id: string;
  version: number;
  revision: number;
  customFields: Values;
};
type Version = Page & { number: number };
type Field = {
  id: string;
  name: string;
  type: string;
  archived: boolean;
  selectable: boolean;
  options: { id: string; name: string; active: boolean }[] | null;
};
type Listing<T> = { data: T[]; nextCursor: string | null };
type Names = { id: string; name: string }[];

const TYPES = [
  "text",
  "number",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "person",
] as const;
type Type = (typeof TYPES)[number];
/** Of the workspace, one of each type. */
const field = Object.fromEntries(TYPES.map((t) => [t, randomUUID()])) as Record<
  Type,
  string
>;
const [red, blue, one, two, inner] = Array.from({ length: 5 }, () =>
  randomUUID(),
) as [string, string, string, string, string];
let project = "";
let target = "";
let teamspace = "";
/** Only of the first project, a choice between "Intern" and nothing else. */
let own = "";

/** A field of the workspace, or of a project, with its options. */
function newField(
  type: Type,
  name: string,
  projectId: string | null = null,
  options: Record<string, string> = {},
  id: string = randomUUID(),
): string {
  admin(`INSERT INTO app.field_definition (id, workspace_id, project_id, name, type)
  VALUES ('${id}', '${ws.own}', ${projectId ? `'${projectId}'` : "NULL"}, '${name}', '${type}');
${Object.entries(options)
  .map(
    ([option, name], n) =>
      `INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position)
  VALUES ('${option}', '${ws.own}', '${id}', '${name}', 'gray', ${n + 1});`,
  )
  .join("\n")}`);
  return id;
}

const inProject = (id = project) => `/projects/${id}/pages`;
const create = (customFields: Values = {}, more: object = {}, who?: Who) =>
  post<Page>(inProject(), { title: "Seite", customFields, ...more }, who);
const patch = (page: Page, change: object, who?: Who) =>
  call("PATCH", `/pages/${page.id}`, who, { version: page.version, ...change });
const set = (page: Page, customFields: Values, who?: Who) =>
  patch(page, { customFields }, who);
const changed = async (page: Page, customFields: Values, who?: Who) =>
  ok<Page>(await set(page, customFields, who));
const read = (page: Page, who?: Who) => get<Page>(`/pages/${page.id}`, who);
const fieldsOf = async (page: Page, who?: Who) =>
  (await get<Listing<Field>>(`/pages/${page.id}/fields?limit=100`, who)).data;
const refused = async (response: Response, id: string) =>
  expect(await refusal(response, 400, "invalid_request")).toMatchObject({
    field: `customFields.${id}`,
  });
/** What each entry about title, labels and values holds of the field. */
const entries = (page: Page, id: string) =>
  sql(
    `SELECT string_agg(COALESCE(field_values->>'${id}', '-'), ' ' ORDER BY number)
       FROM app.page_version WHERE page_id = '${page.id}' AND reason = 'change'`,
  );
const save = (page: Page) =>
  post<Version>(`/pages/${page.id}/versions`, { name: "Stand" });
const restore = async (page: Page, number: number) =>
  ok<Page>(
    await call(
      "POST",
      `/pages/${page.id}/versions/${number}/restore`,
      "manager",
      {},
      { "If-Match": `"${page.revision}"` },
    ),
  );
const move = async (page: Page, to: object) =>
  ok<Page>(
    await call("PUT", `/pages/${page.id}/place`, "manager", {
      ...{ version: page.version, ...to },
    }),
  );
const lock = async (page: Page) =>
  ok(
    await call("PUT", `/pages/${page.id}/protection`, "manager", {
      protection: "locked",
    }),
  );
const lastChange = (page: Page) =>
  sql(
    `SELECT kind || ' ' || version FROM app.change WHERE object_id = '${page.id}' ORDER BY seq DESC LIMIT 1`,
  );

beforeAll(async () => {
  await setUp();
  secure("admin");
  sql(
    `UPDATE app.workspace_member SET role_id = ${role("guest")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.plain}'`,
  );
  project = await place("project", "Quelle", "member");
  target = await place("project", "Ziel", "leaver");
  teamspace = await place("teamspace", "Wissen", "member");
  enter("project", target, "plain", "viewer");
  for (const type of TYPES) {
    const options: Record<string, string> =
      type === "single_select"
        ? { [red]: "Rot", [blue]: "Blau" }
        : type === "multi_select"
          ? { [one]: "Eins", [two]: "Zwei" }
          : {};
    newField(type, `Feld ${type}`, null, options, field[type]);
  }
  own = newField("single_select", "Eigenes", project, { [inner]: "Intern" });
});
afterAll(tearDown);

const valid = (): Record<Type, Value> => ({
  text: "Text",
  number: 0,
  date: "2026-02-28",
  checkbox: false,
  single_select: red,
  multi_select: [one, two],
  person: ids.leaver,
});

describe("the values of a page", () => {
  it("are of every type, checked like those of a task", async () => {
    const all = Object.fromEntries(
      TYPES.map((type) => [field[type], valid()[type]]),
    );
    const page = await create({ ...all, [own]: inner });
    expect(page.customFields).toEqual({ ...all, [own]: inner });
    expect(await read(page)).toEqual(page);
    const bad: Record<Type, Value> = {
      ...{ text: 5, number: "5", date: "2026-02-30", checkbox: "ja" },
      ...{ single_select: one, multi_select: [red], person: ids.outsider },
    };
    for (const type of TYPES) {
      const values = { [field[type]]: bad[type] };
      await refused(await set(page, values), field[type]);
      await refused(
        await call("POST", inProject(), "manager", {
          ...{ title: "X", customFields: values },
        }),
        field[type],
      );
    }
    expect(await read(page)).toEqual(page);
  });

  it("change with a version of the page, and go when they are emptied", async () => {
    const page = await create({ [field.text]: "a", [field.number]: 1 });
    // What is there already is no change.
    expect(await changed(page, { [field.text]: "a" })).toMatchObject({
      version: 1,
    });
    const next = await changed(page, { [field.text]: "b" });
    expect(next).toMatchObject({
      version: 2,
      customFields: { [field.text]: "b", [field.number]: 1 },
    });
    expect(lastChange(page)).toBe("upsert 2");
    const both = await ok<Page>(
      await patch(next, {
        ...{ title: "Neu", customFields: { [field.text]: null } },
      }),
    );
    expect(both).toMatchObject({ version: 3, title: "Neu" });
    expect(both.customFields).toEqual({ [field.number]: 1 });
    expect(entries(page, field.text)).toBe("a b -");
    // A new title leaves them.
    expect(
      (await ok<Page>(await patch(both, { title: "Neuer" }))).customFields,
    ).toEqual({ [field.number]: 1 });
  });

  it("do not overwrite each other when two change them at once", async () => {
    const page = await create();
    const answers = await Promise.all([
      set(page, { [field.text]: "a" }),
      set(page, { [field.number]: 2 }, "member"),
    ]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const won = await ok<Page>(answers.find(({ status }) => status === 200)!);
    expect(await read(page)).toMatchObject({
      version: 2,
      customFields: won.customFields,
    });
  });

  it("are of the workspace and of the project the page lies in", async () => {
    const elsewhere = newField("text", "Nur im Ziel", target);
    const page = await create();
    await refused(await set(page, { [elsewhere]: "x" }), elsewhere);
    const unknown = randomUUID();
    await refused(await set(page, { [unknown]: "x" }), unknown);
    const inTeamspace = `/teamspaces/${teamspace}/pages`;
    await refused(
      await call("POST", inTeamspace, "manager", {
        ...{ title: "X", customFields: { [own]: inner } },
      }),
      own,
    );
    const known = await post<Page>(inTeamspace, {
      ...{ title: "X", customFields: { [field.text]: "x" } },
    });
    const named = (fields: Field[]) => fields.map(({ id }) => id);
    expect(named(await fieldsOf(page))).toContain(own);
    expect(named(await fieldsOf(page))).not.toContain(elsewhere);
    expect(named(await fieldsOf(known))).not.toContain(own);
    // In parts, by name.
    const first = await get<Listing<Field>>(
      `/pages/${page.id}/fields?limit=1&fields=id`,
    );
    const second = await get<Listing<Field>>(
      `/pages/${page.id}/fields?limit=1&fields=id&cursor=${first.nextCursor}`,
    );
    expect([...first.data, ...second.data]).toEqual(
      (await fieldsOf(page)).slice(0, 2).map(({ id }) => ({ id })),
    );
  });

  it("of an archived field or an inactive option stay or go, but are not set anew", async () => {
    const [gone, stays] = [randomUUID(), randomUUID()];
    const choice = newField("multi_select", "Wahl", null, {
      ...{ [gone]: "Alt", [stays]: "Neu" },
    });
    const old = newField("text", "Abgelegt");
    const page = await create({ [choice]: [gone], [old]: "a" });
    const other = await create();
    sql(`UPDATE app.field_option SET active = false WHERE id = '${gone}'`);
    sql(`UPDATE app.field_definition SET archived = true WHERE id = '${old}'`);

    const kept = await changed(page, { [choice]: [gone, stays], [old]: "a" });
    expect(kept.customFields).toEqual({ [choice]: [gone, stays], [old]: "a" });
    await refused(await set(kept, { [old]: "b" }), old);
    await refused(await set(other, { [old]: "a" }), old);
    await refused(await set(other, { [choice]: [gone] }), choice);
    expect(await fieldsOf(kept)).toContainEqual(
      expect.objectContaining({ id: old, archived: true, selectable: false }),
    );
    expect((await fieldsOf(other)).map(({ id }) => id)).not.toContain(old);
    const emptied = await changed(kept, { [old]: null });
    expect(emptied.customFields).toEqual({ [choice]: [gone, stays] });
    await refused(await set(emptied, { [old]: "a" }), old);
  });
});

describe("the rights to a page", () => {
  it("are those to its values", async () => {
    const page = await post<Page>(inProject(target), {
      ...{ title: "Seite", customFields: { [field.text]: "a" } },
    });
    const change = { [field.text]: "b" };
    expect(await read(page, "plain")).toMatchObject({
      customFields: { [field.text]: "a" },
    });
    await refusal(await set(page, change, "plain"), 403, "forbidden");
    for (const who of ["member", "outsider", "stranger", "admin"] as const) {
      await refusal(await set(page, change, who), 404, "not_found");
      await refusal(
        await call("GET", `/pages/${page.id}/fields`, who),
        404,
        "not_found",
      );
    }
    const remove = `DELETE FROM field_value WHERE page_id = '${page.id}';`;
    const add = `INSERT INTO field_value (workspace_id, page_id, definition_id, type, number_value)
  VALUES ('${ws.own}', '${page.id}', '${field.number}', 'number', 1);`;
    for (const who of ["plain", "member", "outsider"] as const) {
      expect(acting(who, `${remove}\n${add}`), who).toContain(
        "row-level security",
      );
      expect(
        acting(
          who,
          `SELECT 'sees ' || count(*) FROM field_value WHERE page_id = '${page.id}';`,
        ),
        who,
      ).toMatch(who === "plain" ? /sees 1/ : /sees 0/);
    }

    await lock(page);
    await refusal(await set(page, change), 409, "page_locked");
    for (const statement of [remove, add]) {
      expect(acting("manager", statement)).toContain("the page is locked");
    }
    await ok(
      await call("PUT", `/pages/${page.id}/editors`, "manager", {
        accounts: [ids.manager],
      }),
    );
    await refusal(await set(page, change, "leaver"), 403, "page_restricted");
    for (const statement of [remove, add]) {
      expect(acting("leaver", statement)).toContain("the page is restricted");
    }
    expect(await changed(page, change)).toMatchObject({ customFields: change });
  });

  it("count for a token by its level for knowledge", async () => {
    const page = await post<Page>(`/teamspaces/${teamspace}/pages`, {
      ...{ title: "Seite", customFields: { [field.number]: 1 } },
    });
    const level = (level: string) =>
      admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.manager}', true);
UPDATE app.api_token SET knowledge_level = '${level}' WHERE user_id = '${ids.manager}';
COMMIT;`);
    const change = { [field.number]: 2 };
    try {
      level("none");
      await refusal(await set(page, change, "managerAgent"), 404, "not_found");
      level("read");
      expect(await read(page, "managerAgent")).toMatchObject({
        customFields: { [field.number]: 1 },
      });
      await refusal(await set(page, change, "managerAgent"), 403, "forbidden");
      level("edit");
      expect(await changed(page, change, "managerAgent")).toMatchObject({
        customFields: change,
      });
    } finally {
      level("manage");
    }
  });

  it("tell whoever was only given the page nothing of them", async () => {
    const page = await create({ [field.text]: "Vertraulich" });
    admin(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id)
  VALUES ('${randomUUID()}', '${page.id}', '${project}', '${ws.own}', '${ids.plain}', ${role("project_editor")});`);
    const url = `/shared-pages/${page.id}`;
    const shared = await get<Page>(url, "plain");
    expect(shared).not.toHaveProperty("customFields");
    await ok(
      await call("PATCH", url, "plain", {
        ...{ version: shared.version, title: "Anders" },
      }),
    );
    expect(await read(page)).toMatchObject({
      ...{ title: "Anders", customFields: { [field.text]: "Vertraulich" } },
    });
    expect(entries(page, field.text)).toBe("Vertraulich Vertraulich");
  });
});

describe("a version of a page", () => {
  it("holds the values, compares them and brings them back", async () => {
    const was = { [field.text]: "a", [field.number]: 1 };
    const page = await create(was, { content: "Text" });
    const old = await save(page);
    expect(old).toMatchObject({ customFields: was });
    const is = { [field.text]: "b", [field.checkbox]: true };
    await changed(page, { ...is, [field.number]: null });
    const now = await save(page);
    expect(
      await get(
        `/pages/${page.id}/versions/compare?from=${old.number}&to=${now.number}`,
      ),
    ).toMatchObject({ from: { customFields: was }, to: { customFields: is } });
    const back = await restore(page, old.number);
    expect(back).toMatchObject({ version: 3, customFields: was });
    expect((await read(page)).customFields).toEqual(was);
  });

  it("brings back only what can be chosen, for the rest the page keeps what it has", async () => {
    const [gone, stays] = [randomUUID(), randomUUID()];
    const choice = newField("multi_select", "Auswahl", null, {
      ...{ [gone]: "Alt", [stays]: "Neu" },
    });
    const single = newField("single_select", "Einzeln", null, {
      [randomUUID()]: "A",
    });
    const optionOf = sql(
      `SELECT id FROM app.field_option WHERE definition_id = '${single}'`,
    );
    const archived = newField("text", "Bald abgelegt");
    const person = newField("person", "Wer");
    const account = randomUUID();
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${account}', 'Kurz', '${account}@buketz.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${account}', ${role("member")});`);
    const page = await create(
      {
        ...{ [choice]: [gone, stays], [single]: optionOf, [archived]: "a" },
        ...{ [person]: account, [own]: inner, [field.text]: "a" },
      },
      { content: "Text" },
    );
    const old = await save(page);
    await changed(page, {
      ...{ [choice]: null, [single]: null, [archived]: "b", [person]: null },
      ...{ [own]: null, [field.text]: "b" },
    });
    admin(`UPDATE app.field_option SET active = false WHERE id IN ('${gone}', '${optionOf}');
UPDATE app.field_definition SET archived = true WHERE id = '${archived}';
DELETE FROM app.auth_user WHERE id = '${account}';`);
    expect((await restore(page, old.number)).customFields).toEqual({
      ...{ [choice]: [stays], [archived]: "b", [own]: inner },
      [field.text]: "a",
    });

    // Where the field cannot be chosen any more, its value of before stays away.
    const { version } = await read(page);
    await move({ ...page, version }, { projectId: target });
    const emptied = await changed({ ...page, version }, { [own]: null });
    expect(emptied.customFields).not.toHaveProperty(own);
    expect((await restore(page, old.number)).customFields).not.toHaveProperty(
      own,
    );
  });
});

describe("a page that goes elsewhere", () => {
  it("takes all values along and names the fields that nobody can choose there", async () => {
    const page = await create({ [own]: inner, [field.text]: "a" });
    const lost = [{ id: own, name: "Eigenes" }];
    const preview = (to: string) =>
      get<{ unselectableFields: Names }>(
        `/pages/${page.id}/place/preview?projectId=${to}`,
      );
    expect((await preview(target)).unselectableFields).toEqual(lost);
    expect((await preview(project)).unselectableFields).toEqual([]);
    expect(
      await ok(
        await call("POST", "/pages/move/preview", "manager", {
          ...{ pages: [page.id], teamspaceId: teamspace },
        }),
      ),
    ).toMatchObject({ unselectableFields: lost });

    const moved = await move(page, { projectId: target });
    expect(moved).toMatchObject({
      version: 1,
      customFields: { [own]: inner, [field.text]: "a" },
    });
    // Whoever only sees the new place reads what the value means, and nothing else of the old one.
    const seen = await fieldsOf(moved, "plain");
    expect(seen).toContainEqual(
      expect.objectContaining({
        ...{ id: own, name: "Eigenes", selectable: false },
        options: [expect.objectContaining({ id: inner, name: "Intern" })],
      }),
    );
    expect(JSON.stringify(seen)).not.toContain(project);
    const list = `/workspaces/${ws.own}/fields`;
    expect(
      (await get<Listing<Field>>(`${list}?limit=100`, "plain")).data.map(
        ({ id }) => id,
      ),
    ).not.toContain(own);
    await refusal(
      await call("GET", `${list}/${own}/options`, "plain"),
      404,
      "not_found",
    );
    const other = await post<Page>(inProject(target), { title: "Ohne" });
    expect((await fieldsOf(other, "plain")).map(({ id }) => id)).not.toContain(
      own,
    );

    // It can stay with others, but not be set at a page here.
    const next = await changed(moved, { [own]: inner, [field.text]: "b" });
    expect(next.customFields).toEqual({ [own]: inner, [field.text]: "b" });
    await refused(await set(other, { [own]: inner }), own);
    const without = await changed(next, { [own]: null });
    await refused(await set(without, { [own]: inner }), own);
    // At home again.
    const back = await move(without, { projectId: project });
    expect(await changed(back, { [own]: inner })).toMatchObject({
      customFields: { [own]: inner },
    });
  });

  it("leaves a copy the values it can have there", async () => {
    const [gone, stays] = [randomUUID(), randomUUID()];
    const choice = newField("multi_select", "Kopie", null, {
      ...{ [gone]: "Alt", [stays]: "Neu" },
    });
    const page = await create({
      ...{ [own]: inner, [field.number]: 0, [choice]: [gone, stays] },
    });
    sql(`UPDATE app.field_option SET active = false WHERE id = '${gone}'`);
    const copyTo = async (projectId: string) => {
      const { pages } = await post<{ pages: { id: string }[] }>("/pages/copy", {
        ...{ pages: [page.id], projectId },
      });
      return (await get<Page>(`/pages/${pages[0]!.id}`)).customFields;
    };
    const fits = { [field.number]: 0, [choice]: [stays] };
    expect(await copyTo(target)).toEqual(fits);
    expect(await copyTo(project)).toEqual({ ...fits, [own]: inner });
  });

  it("keeps them in the trash, until it ends for good", async () => {
    const page = await create({ [own]: inner });
    await ok(
      await call("DELETE", `/pages/${page.id}`, "manager", undefined, {
        "If-Match": `"${page.version}"`,
      }),
    );
    const { data } = await get<Listing<Page>>(
      `/projects/${project}/trash/pages?limit=100`,
    );
    expect(data.find(({ id }) => id === page.id)).toMatchObject({
      customFields: { [own]: inner },
    });
    expect(
      await get(`/pages/${page.id}/restore/preview?projectId=${target}`),
    ).toMatchObject({ unselectableFields: [{ id: own }] });
    const back = await ok<Page>(
      await call("POST", `/pages/${page.id}/restore`, "manager", {
        version: page.version,
      }),
    );
    expect(back).toMatchObject({ customFields: { [own]: inner } });
    sql(`DELETE FROM app.page WHERE id = '${page.id}'`);
    expect(
      sql(`SELECT count(*) FROM app.field_value WHERE page_id = '${page.id}'`),
    ).toBe("0");
  });
});

describe("the search", () => {
  type Hit = {
    id: string;
    title: string;
    section: { id: string; text: string } | null;
    excerpt: { text: string } | null;
  };
  const find = async (q: string, who?: Who, more = "") =>
    (
      await get<Listing<Hit>>(
        `/search?q=${encodeURIComponent(q)}&workspace=${ws.own}${more}`,
        who,
      )
    ).data;
  const found = async (q: string, who?: Who, more?: string) =>
    (await find(q, who, more)).map(({ id }) => id);

  it("finds a page by values of every type, where the page is seen", async () => {
    const [option, several] = [randomUUID(), randomUUID()];
    const choice = newField("single_select", "Vogel", project, {
      [option]: "Zebrafink",
    });
    const choices = newField("multi_select", "Vögel", null, {
      [several]: "Rohrdommel",
    });
    const page = await create({
      ...{ [field.text]: "Kesselflicker am Werk", [field.number]: 48213.5 },
      ...{ [field.date]: "1987-03-17", [field.checkbox]: true },
      ...{ [choice]: option, [choices]: [several] },
      [field.person]: ids.leaver,
    });
    const words = [
      ...["Kesselflicker", '"am Werk"', "48213,5", "48213.5", "17.03.1987"],
      ...["Zebrafink", "Rohrdommel"],
    ];
    for (const word of words) {
      expect(await found(word), word).toEqual([page.id]);
      for (const who of ["plain", "owner", "outsider"] as const) {
        expect(await found(word, who), `${who} ${word}`).toEqual([]);
      }
    }
    expect(await found("Konto leaver", "manager", "&kind=page")).toContain(
      page.id,
    );
    expect((await find("Zebrafink"))[0]).toMatchObject({
      section: { id: "customFields", text: "Eigenschaften" },
    });

    // Another name of an option, and a value that goes.
    sql(
      `UPDATE app.field_option SET name = 'Goldammer' WHERE id = '${option}'`,
    );
    expect(await found("Goldammer")).toEqual([page.id]);
    expect(await found("Zebrafink")).toEqual([]);
    const next = await changed(page, { [field.text]: null });
    expect(await found("Kesselflicker")).toEqual([]);

    // The field stays behind, its value does not, and nothing tells where it is from.
    const moved = await move(next, { projectId: target });
    const [hit] = await find("Goldammer", "plain");
    expect(hit).toMatchObject({ id: page.id });
    expect(JSON.stringify(hit)).not.toContain(project);
    expect(await found("Goldammer", "member")).toEqual([]);

    await ok(
      await call("DELETE", `/pages/${page.id}`, "manager", undefined, {
        "If-Match": `"${moved.version}"`,
      }),
    );
    expect(await found("Goldammer")).toEqual([]);
    expect(await found("Goldammer", "manager", "&state=deleted")).toEqual([
      page.id,
    ]);
    for (const who of ["plain", "member"] as const) {
      expect(await found("Goldammer", who, "&state=deleted")).toEqual([]);
    }
  });

  it("does not find a page by them for whoever only has a share of it", async () => {
    const page = await create(
      { [field.text]: "Scherenschleifer" },
      { title: "Nachtigall", content: "Buchfink" },
    );
    admin(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id)
  VALUES ('${randomUUID()}', '${page.id}', '${project}', '${ws.own}', '${ids.plain}', ${role("project_viewer")});`);
    await waitFor(
      () => found("Buchfink", "plain"),
      (hits) => hits.length === 1,
      60_000,
      200,
    );
    expect(await found("Scherenschleifer")).toEqual([page.id]);
    expect(await found("Scherenschleifer", "plain")).toEqual([]);
    expect(await found("contains:cherenschleif", "plain")).toEqual([]);
    // Nor does it tell that there is one.
    for (const q of [
      "Nachtigall !Scherenschleifer",
      "Nachtigall | Scherenschleifer",
    ]) {
      const hits = await find(q, "plain");
      expect(hits, q).toMatchObject([{ id: page.id, title: "Nachtigall" }]);
      expect(JSON.stringify(hits)).not.toContain("Scherenschleifer");
    }
  });
});

describe("the exports", () => {
  it("name the values, also of a field the page has left behind", async () => {
    const page = await create({
      ...{ [own]: inner, [field.person]: ids.leaver },
      ...{ [field.multi_select]: [one, two], [field.checkbox]: false },
    });
    await move(page, { projectId: target });
    const markdown = await call("GET", `/pages/${page.id}/export`, "plain");
    expect(markdown.status).toBe(200);
    expect(await markdown.text()).toContain(`fields:
  - name: "Eigenes"
    type: "single_select"
    value: "Intern"
  - name: "Feld checkbox"
    type: "checkbox"
    value: false
  - name: "Feld multi_select"
    type: "multi_select"
    value: ["Eins", "Zwei"]
  - name: "Feld person"
    type: "person"
    value: "Konto leaver"
---
`);
    const { pages } = await get<{
      pages: (Page & {
        formerFields: { id: string; name: string }[];
        versions: { customFields: Values }[] | null;
      })[];
    }>(`/workspaces/${ws.own}/export`);
    const found = pages.find(({ id }) => id === page.id)!;
    expect(found.customFields).toEqual({
      ...{ [own]: inner, [field.checkbox]: false },
      [field.multi_select]: [one, two],
      [field.person]: { id: ids.leaver, name: "Konto leaver" },
    });
    expect(found.formerFields).toEqual([
      {
        ...{ id: own, name: "Eigenes", type: "single_select" },
        options: [{ id: inner, name: "Intern" }],
      },
    ]);
  });
});

describe("the conversion of a field", () => {
  type Preview = {
    state: string;
    values: Record<string, number>;
    newOptions: { total: number };
    data: { target: string; id: string; name: string }[];
  };
  const url = (id: string) => `/workspaces/${ws.own}/fields/${id}/conversion`;
  const preview = (id: string, type: Type) =>
    get<Preview>(`${url(id)}?type=${type}`, "admin");
  const convert = (id: string, type: Type, { state, values }: Preview) =>
    call("POST", url(id), "admin", {
      ...{ type, state, emptied: values.notConvertible },
    });

  it("takes the values of pages along, also where they are locked or in the trash", async () => {
    const wish = newField("text", "Umwandlung");
    const good = await create({ [wish]: "5" }, { title: "Gut" });
    const bad = await create({ [wish]: "bald" }, { title: "Schlecht" });
    const gone = await create({ [wish]: "6" }, { title: "Weg" });
    await lock(good);
    await ok(
      await call("DELETE", `/pages/${gone.id}`, "manager", undefined, {
        "If-Match": `"${gone.version}"`,
      }),
    );
    // The admin is in no place, so the pages are only counted.
    const blind = await preview(wish, "number");
    expect(blind.values).toMatchObject({
      ...{ total: 3, notConvertible: 1, hidden: 3, hiddenNotConvertible: 1 },
    });
    expect(blind.data).toEqual([]);
    expect(JSON.stringify(blind)).not.toContain("bald");
    enter("project", project, "admin", "viewer");
    const plan = await preview(wish, "number");
    expect(plan.values).toMatchObject({ hidden: 1, hiddenNotConvertible: 0 });
    expect(plan.data).toEqual([
      expect.objectContaining({
        ...{ target: "page", id: bad.id, name: "Schlecht" },
      }),
    ]);

    // A value that comes in between makes the preview outdated.
    const late = await create({ [wish]: "7" });
    await refusal(
      await convert(wish, "number", plan),
      409,
      "conversion_outdated",
    );
    expect(
      await ok(
        await convert(wish, "number", await preview(wish, "number")),
        200,
      ),
    ).toMatchObject({ converted: 3, emptied: 1 });
    expect(await read(good)).toMatchObject({
      ...{ version: 2, customFields: { [wish]: 5 }, protection: "locked" },
    });
    expect(lastChange(good)).toBe("upsert 2");
    expect(await read(late)).toMatchObject({ customFields: { [wish]: 7 } });
    const emptied = await read(bad);
    expect(emptied).toMatchObject({ version: 2, customFields: {} });
    expect(entries(bad, wish)).toBe("bald -");
    expect(entries(gone, wish)).toBe("6 6");
    expect(
      sql(
        `SELECT created_by FROM app.page_version WHERE page_id = '${bad.id}' ORDER BY number DESC LIMIT 1`,
      ),
    ).toBe(ids.admin);
    // The old value has another type now, so it does not come back.
    await refused(await set(emptied, { [wish]: "bald" }), wish);
  });

  it("tells nothing of pages in the personal area of somebody else", async () => {
    const wish = newField("text", "Privates");
    admin(`INSERT INTO app.personal (id, workspace_id, owner_id)
  SELECT gen_random_uuid(), '${ws.own}', '${ids.member}'
   WHERE NOT EXISTS (SELECT 1 FROM app.personal WHERE workspace_id = '${ws.own}' AND owner_id = '${ids.member}');`);
    const area = sql(
      `SELECT id FROM app.personal WHERE workspace_id = '${ws.own}' AND owner_id = '${ids.member}'`,
    );
    const page = await post<Page>(
      `/personal-areas/${area}/pages`,
      { title: "Privat", customFields: { [wish]: "geheim" } },
      "member",
    );
    const plan = await preview(wish, "single_select");
    expect(plan.values.total).toBe(0);
    expect(plan.newOptions.total).toBe(0);
    await ok(await convert(wish, "single_select", plan));
    // Its option would have told everybody.
    expect(await read(page, "member")).toMatchObject({ customFields: {} });
  });

  it("and a change of the page at the same time come one after the other", async () => {
    const wish = newField("text", "Zugleich");
    const page = await create({ [wish]: "1" });
    const [converted, written] = await Promise.all([
      convert(wish, "number", await preview(wish, "number")),
      set(page, { [wish]: "2" }),
    ]);
    const { customFields } = await read(page);
    if (converted.status === 200) {
      expect(written.status).not.toBe(200);
      expect(customFields).toEqual({ [wish]: 1 });
    } else {
      await refusal(converted, 409, "conversion_outdated");
      expect(written.status).toBe(200);
      expect(customFields).toEqual({ [wish]: "2" });
    }
  });
});

describe("what a value stands for", () => {
  it("is used by the page when it is a file", async () => {
    const file = randomUUID();
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, project_id, name) VALUES ('${file}', '${ws.own}', '${project}', 'A.txt');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${file}', '${ws.own}', 1, 'A.txt', 'application/octet-stream', 0, repeat('0', 64), '${createStorageKey()}');
COMMIT;`);
    const uses = () =>
      sql(
        `SELECT string_agg(kind || ' ' || object_id || ' ' || place_id || ' ' || reason, ',') FROM app.file_uses(ARRAY['${file}']::uuid[])`,
      );
    const page = await create({ [field.text]: `/files/${file}` });
    expect(uses()).toBe(`page ${page.id} ${project} content`);
    await changed(page, { [field.text]: null });
    expect(uses()).toBe("");
  });

  it("goes with the account that it names, also from a locked page", async () => {
    const page = await create({
      ...{ [field.person]: ids.leaver, [field.number]: 1 },
    });
    await lock(page);
    admin(
      `INSERT INTO app.instance_admin (user_id) VALUES ('${ids.admin}') ON CONFLICT DO NOTHING;`,
    );
    expect(
      acting("admin", `SELECT app.delete_account('${ids.leaver}');`),
    ).toContain('"deleted"');
    expect(await read(page)).toMatchObject({
      ...{ version: 2, customFields: { [field.number]: 1 }, updatedBy: null },
    });
    expect(lastChange(page)).toBe("upsert 2");
    expect(entries(page, field.person)).toBe(`${ids.leaver} -`);
  });

  it("goes with the project of its field, wherever the page is by then", async () => {
    const short = await place("project", "Vorüber");
    const only = newField("text", "Nur dort", short);
    const page = await post<Page>(inProject(short), {
      ...{ title: "Bleibt", customFields: { [only]: "a", [field.number]: 1 } },
    });
    await move(page, { projectId: target });
    const { version } = await get<{ version: number }>(`/projects/${short}`);
    await ok(
      await call("DELETE", `/projects/${short}`, "manager", undefined, {
        "If-Match": String(version),
      }),
    );
    expect((await fieldsOf(page, "plain")).map(({ id }) => id)).toContain(only);
    sql(
      `UPDATE app.trashed_place SET deleted_at = now() - interval '31 days' WHERE place_id = '${short}'`,
    );
    sql("INSERT INTO app.job (type) VALUES ('places.purge')");
    await waitFor(
      async () => sql(`SELECT count(*) FROM app.project WHERE id = '${short}'`),
      (count) => count === "0",
      60_000,
      200,
    );
    expect(await read(page)).toMatchObject({
      ...{ version: 2, customFields: { [field.number]: 1 } },
    });
    expect(entries(page, only)).toBe("a -");
  }, 90_000);
});
