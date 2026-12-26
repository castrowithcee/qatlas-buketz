import { randomInt, randomUUID } from "node:crypto";
import type { Browser, Locator, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, goTo, hydrated, type Member, sql } from "./fixtures";

/** What the tests of apps have in common: the store of the design with its app. */

/** Words of the base that nobody who only uses an app may read. */
export const SECRET = { base: "Geheimlager", table: "Geheimtabelle" };

export async function send<T = { id: string; version: number }>(
  page: Page,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  data?: object,
  /** What a deletion is based on. */
  version?: number,
) {
  const answer = await page.request.fetch(`/api/v1/${path}`, {
    method,
    headers: {
      Origin: baseUrl,
      "Idempotency-Key": randomUUID(),
      ...(Buffer.isBuffer(data) && {
        "Content-Type": "application/octet-stream",
      }),
      ...(version !== undefined && { "If-Match": `"${version}"` }),
    },
    data,
  });
  const text = await answer.text();
  expect(answer.ok(), `${method} ${path}: ${text}`).toBe(true);
  return (text ? JSON.parse(text) : null) as T;
}

/** An id for a page or block of an app. */
export const partId = () => `a${randomUUID().replaceAll("-", "").slice(0, 11)}`;
export const frame = (x: number, y: number, w: number, h: number) => ({
  id: partId(),
  x,
  y,
  w,
  h,
});
export const free = (name: string, symbol: string, blocks: object[]) => ({
  id: partId(),
  name,
  symbol,
  kind: "free",
  blocks,
});

const WINES = [
  ["Riesling vom Kalkstein", "Weingut Sander", 84, 1500, "Riesling"],
  ["Pinot Gris Réserve", "Domaine Lorrel", 36, 900, "Grauburgunder"],
  ["Barbera d’Asti", "Cascina Bertoldi", 9, 120, "Barbera"],
  ["Riesling Spätlese", "Weingut Hallgrub", 92, 4000, "Riesling"],
  ["Nebbiolo Langhe", "Cascina Bertoldi", 10, 100, null],
] as const;
const ORDERS = [
  ["B-1039", "Bezahlt"],
  ["B-1040", "Bezahlt"],
  ["B-1045", "Versendet"],
  ["B-1048", null],
] as const;

/** The base of a store that the account manages, with its views and what an app over it is made of. */
export async function addStore(page: Page, { userId, workspace }: Member) {
  const ids = <T extends string>(...names: T[]) =>
    Object.fromEntries(names.map((name) => [name, randomUUID()])) as Record<
      T,
      string
    >;
  const base = randomUUID();
  const table = ids("wines", "orders");
  const field = ids(
    ...(["name", "maker", "stock", "worth", "grape", "label"] as const),
    ...(["number", "state"] as const),
  );
  const grape = ids("Riesling", "Grauburgunder", "Barbera");
  const state = ids("Bezahlt", "Versendet");
  const place = (of: string) => `'${workspace.id}', '${base}', '${of}'`;
  const options = (of: string, id: string, names: Record<string, string>) =>
    Object.entries(names)
      .map(
        ([name, option], n) =>
          `('${option}', ${place(of)}, '${id}', '${name}', 'green', ${n + 1})`,
      )
      .join(", ");
  const entry = (of: string, n: number, doc: Record<string, unknown>) =>
    `(${place(of)}, '${JSON.stringify(doc)}', ${n + 1})`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', '${SECRET.base}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES
  ('${table.wines}', '${workspace.id}', '${base}', '${SECRET.table}', 1), ('${table.orders}', '${workspace.id}', '${base}', 'Bestellungen', 2);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format, currency) VALUES
  ('${field.name}', ${place(table.wines)}, 'Name', 'text', 1, NULL, NULL),
  ('${field.maker}', ${place(table.wines)}, 'Weingut', 'text', 2, NULL, NULL),
  ('${field.stock}', ${place(table.wines)}, 'Bestand', 'number', 3, 'plain', NULL),
  ('${field.worth}', ${place(table.wines)}, 'Lagerwert', 'number', 4, 'currency', 'EUR'),
  ('${field.grape}', ${place(table.wines)}, 'Rebsorte', 'single_select', 5, NULL, NULL),
  ('${field.label}', ${place(table.wines)}, 'Etikett', 'file', 6, NULL, NULL),
  ('${field.number}', ${place(table.orders)}, 'Nummer', 'text', 1, NULL, NULL),
  ('${field.state}', ${place(table.orders)}, 'Status', 'single_select', 2, NULL, NULL);
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position) VALUES
  ${options(table.wines, field.grape, grape)}, ${options(table.orders, field.state, state)};
INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position) VALUES
  ${[
    ...WINES.map(([name, maker, stock, worth, of], n) =>
      entry(table.wines, n, {
        [field.name]: name,
        [field.maker]: maker,
        [field.stock]: stock,
        [field.worth]: worth,
        ...(of && { [field.grape]: grape[of] }),
      }),
    ),
    ...ORDERS.map(([number, of], n) =>
      entry(table.orders, n, {
        [field.number]: number,
        ...(of && { [field.state]: state[of] }),
      }),
    ),
  ].join(",\n  ")};`);

  const at = `bases/${base}`;
  async function addView(
    of: keyof typeof table,
    name: string,
    presentation: string,
    options: object,
  ) {
    const views = `${at}/tables/${table[of]}/views`;
    const { id, version } = await send(page, "POST", views, {
      name,
      presentation,
      options,
    });
    await send(page, "PATCH", `${views}/${id}`, { version, shared: true });
    return id;
  }
  async function addApp(name: string, pages: object[], isPublished = true) {
    const { id } = await send(page, "POST", `${at}/apps`, {
      name,
      icon: "warehouse",
      color: "#2e7d4f",
      document: { version: 1, pages },
    });
    if (isPublished) {
      await send(page, "POST", `${at}/apps/${id}/publish`, { version: 1 });
    }
    return {
      id,
      path: `/a/${id}`,
      /** The former address. The editor and the eyes of others are still below it. */
      inWorkspace: `/workspaces/${workspace.id}/apps/${id}`,
    };
  }
  /** With a level for whom to use it. */
  const giveAccess = (app: { id: string }, accountId: string, level: string) =>
    send(page, "POST", `${at}/apps/${app.id}/access`, { accountId, level });
  type Entry = { id: string; version: number; values: Record<string, unknown> };
  const entriesOf = (of: keyof typeof table) =>
    `${at}/tables/${table[of]}/entries`;
  /** As the base has it by now. */
  async function readEntry(of: keyof typeof table, name: string) {
    const { data } = await send<{ data: { id: string; name: string }[] }>(
      page,
      "GET",
      entriesOf(of),
    );
    const { id } = data.find((entry) => entry.name === name)!;
    return send<Entry>(page, "GET", `${entriesOf(of)}/${id}`);
  }
  /** As somebody does it who edits the base. */
  async function changeEntry(
    of: keyof typeof table,
    name: string,
    values: Record<string, unknown>,
  ) {
    const { id, version } = await readEntry(of, name);
    await send(page, "PATCH", `${entriesOf(of)}/${id}`, { version, values });
  }
  return {
    ...{ base, at, table, field, addView, addApp },
    ...{ giveAccess, readEntry, changeEntry },
  };
}
export type Store = Awaited<ReturnType<typeof addStore>>;

/** The app "Lager" of the design. */
export async function addLager(page: Page, store: Store) {
  const { table, field, addView, addApp } = store;
  const low = await addView("wines", "Knappe Weine", "chart", {
    filter: {
      conditions: [{ fieldId: field.stock, comparison: "lte", values: [11] }],
    },
    chart: { kind: "number", value: { summary: "count" } },
  });
  const worth = await addView("wines", "Wert im Lager", "chart", {
    chart: { kind: "number", value: { summary: "sum", fieldId: field.worth } },
  });
  const byGrape = await addView("wines", "Bestand nach Rebsorte", "chart", {
    group: { fieldId: field.grape },
    chart: { kind: "bar", value: { summary: "sum", fieldId: field.stock } },
  });
  const cards = await addView("wines", "Karten", "gallery", {
    fields: [field.maker],
    imageField: field.label,
  });
  const list = await addView("wines", "Bestandsliste", "table", {
    fields: [field.maker, field.stock, field.worth, field.grape],
    sort: [{ fieldId: field.stock, descending: true }],
    summaries: { [field.stock]: "sum" },
  });
  const board = await addView("orders", "Nach Status", "board", {
    fields: [],
    group: { fieldId: field.state },
  });
  const pages = [
    free("Heute", "layout-dashboard", [
      { ...frame(0, 0, 4, 2), type: "view", viewId: low },
      { ...frame(4, 0, 4, 2), type: "view", viewId: worth },
      { ...frame(0, 2, 7, 7), type: "view", viewId: byGrape },
      {
        ...frame(7, 2, 5, 7),
        type: "form",
        tableId: table.orders,
        title: "Bestellung erfassen",
        fields: [{ fieldId: field.number, required: true }],
      },
      {
        ...frame(0, 9, 12, 1),
        type: "text",
        text: "Ansprechpartnerin im Lager: Jana",
      },
    ]),
    {
      id: partId(),
      name: "Weine",
      symbol: "wine",
      kind: "list",
      tableId: table.wines,
      subtitleFieldId: field.maker,
      blocks: [
        { ...frame(0, 0, 4, 6), type: "field", fieldId: field.label },
        {
          ...frame(4, 0, 8, 2),
          type: "field",
          fieldId: field.name,
          large: true,
        },
        { ...frame(4, 2, 4, 2), type: "field", fieldId: field.maker },
        { ...frame(8, 2, 4, 2), type: "field", fieldId: field.worth },
        {
          ...frame(4, 4, 4, 2),
          type: "field",
          fieldId: field.stock,
          editable: true,
        },
      ],
    },
    free("Sortiment", "package", [
      { ...frame(0, 0, 12, 6), type: "view", viewId: cards },
      { ...frame(0, 6, 12, 6), type: "view", viewId: list },
    ]),
    free("Bestellungen", "square-kanban", [
      { ...frame(0, 0, 12, 10), type: "view", viewId: board },
    ]),
  ];
  return { ...(await addApp("Lager", pages)), pages };
}

export const region = (within: Page | Locator, name: string | RegExp) =>
  within.getByRole("region", { name, exact: true });
export const pages = (page: Page) =>
  page.getByRole("navigation", { name: "Seiten der App" });
export const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
export const card = (page: Page, name: string) =>
  page.locator("[data-card]").filter({ hasText: name });

export const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
/** Somebody without an account, with an own budget for the limits per address. */
export const stranger = (browser: Browser, width: number) =>
  browser.newContext({
    baseURL: baseUrl,
    viewport: { width, height: 760 },
    extraHTTPHeaders: {
      "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
    },
  });
/** Whoever manages the base opens the sheet with the access to an app, with the keys. */
export async function openAccess(
  page: Page,
  { workspace }: Member,
  base: string,
  app = "Lager",
) {
  await goTo(page, `/workspaces/${workspace.id}/bases/${base}/apps`);
  const button = page.getByRole("button", {
    name: `Zugang zu ${app}`,
    exact: true,
  });
  await hydrated(button);
  await button.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", {
    name: `Zugang zu „${app}“`,
    exact: true,
  });
  const radio = (name: RegExp) => sheet.getByRole("radio", { name });
  await expect(radio(/^Nur Eingeladene/)).toBeVisible();
  return { sheet, radio };
}

export const THANKS = "Schön, dass du kommst.";
export const AT_MAIL = "@beispiel.example";
export const BY_HAND = "Omar Said";

/** The app "Weinprobe" of the design, which everybody opens, with one registration that somebody added in the base. */
export async function addTasting(page: Page, { userId, workspace }: Member) {
  const [base, tastings, people] = Array.from({ length: 3 }, () =>
    randomUUID(),
  ) as [string, string, string];
  const [tasting, name, count, mail] = Array.from({ length: 4 }, () =>
    randomUUID(),
  ) as [string, string, string, string];
  const place = (table: string) => `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Sortiment');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES
  ('${tastings}', '${workspace.id}', '${base}', 'Verkostungen', 1), ('${people}', '${workspace.id}', '${base}', 'Anmeldungen', 2);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format) VALUES
  ('${tasting}', ${place(tastings)}, 'Name', 'text', 1, NULL),
  ('${name}', ${place(people)}, 'Name', 'text', 1, NULL),
  ('${count}', ${place(people)}, 'Personen', 'number', 2, 'plain'),
  ('${mail}', ${place(people)}, 'E-Mail', 'email', 3, NULL);
INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position) VALUES
  (${place(tastings)}, '${JSON.stringify({ [tasting]: "Riesling im Vergleich" })}', 1),
  (${place(tastings)}, '${JSON.stringify({ [tasting]: "Rotweine aus dem Piemont" })}', 2),
  (${place(people)}, '${JSON.stringify({ [name]: BY_HAND, [count]: 4 })}', 1);`);
  const link = await send(
    page,
    "POST",
    `bases/${base}/tables/${people}/fields`,
    {
      ...{ name: "Verkostung", type: "link" },
      link: { kind: "entry", tableId: tastings, multiple: false },
    },
  );
  const form = {
    ...{ ...frame(0, 1, 7, 7), type: "form", tableId: people },
    ...{ title: "Zur Verkostung anmelden", thanks: THANKS },
    fields: [
      { fieldId: name, required: true },
      { fieldId: link.id, required: true },
      { fieldId: count },
      { fieldId: mail },
    ],
  };
  const text =
    "Wähl eine Verkostung und sag uns, mit wie vielen Personen du kommst.";
  const app = await send(page, "POST", `bases/${base}/apps`, {
    ...{ name: "Weinprobe", icon: "wine", color: "#8c2f3f" },
    document: {
      version: 1,
      pages: [
        free("Platz reservieren", "calendar", [
          { ...frame(0, 0, 7, 1), type: "text", text },
          form,
        ]),
      ],
    },
  });
  await send(page, "POST", `bases/${base}/apps/${app.id}/publish`, {
    version: 1,
  });
  sql(`INSERT INTO app.base_app_public (app_id, workspace_id, base_id, created_by)
VALUES ('${app.id}', '${workspace.id}', '${base}', '${userId}');`);
  return {
    ...{ base, path: `/a/${app.id}` },
    table: `/workspaces/${workspace.id}/bases/${base}/tabellen/${people}`,
    /** The registrations in the base by now, by name. */
    async registered() {
      type Entry = { name: string; values: Record<string, unknown> };
      const { data } = await send<{ data: Entry[] }>(
        page,
        "GET",
        `bases/${base}/tables/${people}/entries`,
      );
      return Object.fromEntries(
        data.map(({ name, values }) => [
          name,
          { count: values[count], mail: values[mail] },
        ]),
      );
    },
  };
}

/** The form for whoever fills it in. */
export function formOf(page: Page) {
  const form = region(page, "Zur Verkostung anmelden");
  const button = (name: string) => form.getByRole("button", { name });
  return {
    ...{
      form,
      submit: button("Absenden"),
      save: button("Änderungen speichern"),
      change: button("Meine Angaben ändern"),
      again: button("Noch etwas eintragen"),
    },
    name: form.getByRole("textbox", { name: "Name (Pflicht)" }),
    count: form.getByRole("spinbutton", { name: "Personen" }),
    mail: form.getByRole("textbox", { name: "E-Mail" }),
    /** Also for the field that is not the first. */
    async choose(tasting: string) {
      const open = button("Verkostung auswählen");
      await open.focus();
      await page.keyboard.press("Enter");
      const sheet = page.getByRole("dialog", { name: "Verkostung" });
      await sheet.getByRole("searchbox").fill(tasting);
      await expect(
        sheet.getByText("1 Eintrag", { exact: true }),
      ).toBeAttached();
      await page.keyboard.press("Enter");
      await expect(sheet).toBeHidden();
      await expect(form).toContainText(tasting);
    },
  };
}
