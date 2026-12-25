import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl, filesScanned } from "../integration/stack";
import {
  expect,
  goTo,
  hydrated,
  type Member,
  reload,
  sql,
  test,
} from "./fixtures";

/** Words of the base that nobody who only uses an app may read. */
const SECRET = { base: "Geheimlager", table: "Geheimtabelle" };

async function send<T = { id: string; version: number }>(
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
const partId = () => `a${randomUUID().replaceAll("-", "").slice(0, 11)}`;
const frame = (x: number, y: number, w: number, h: number) => ({
  id: partId(),
  x,
  y,
  w,
  h,
});
const free = (name: string, symbol: string, blocks: object[]) => ({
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
async function addStore(page: Page, { userId, workspace }: Member) {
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
    return { id, path: `/workspaces/${workspace.id}/apps/${id}` };
  }
  return { base, at, table, field, addView, addApp };
}
type Store = Awaited<ReturnType<typeof addStore>>;

/** The app "Lager" of the design. */
async function addLager(page: Page, store: Store) {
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

const region = (within: Page | Locator, name: string | RegExp) =>
  within.getByRole("region", { name, exact: true });
const pages = (page: Page) =>
  page.getByRole("navigation", { name: "Seiten der App" });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const card = (page: Page, name: string) =>
  page.locator("[data-card]").filter({ hasText: name });

/** Nothing reaches beyond the window, and no block has a bar of its own to scroll. */
async function expectNoScrolling(page: Page) {
  await expect(page.locator("[data-block] [aria-busy=true]")).toHaveCount(0);
  expect(
    await page.evaluate(() => {
      const root = document.documentElement;
      const scrolls = (element: Element) => {
        // Such as the values of a chart, folded until somebody wants them.
        if (!element.checkVisibility()) return false;
        const { overflowX, overflowY } = getComputedStyle(element);
        const may = (overflow: string) => /auto|scroll/.test(overflow);
        return (
          (may(overflowX) && element.scrollWidth > element.clientWidth) ||
          (may(overflowY) && element.scrollHeight > element.clientHeight)
        );
      };
      return {
        beyond: Math.max(0, root.scrollWidth - root.clientWidth),
        blocks: [...document.querySelectorAll("[data-block] *")]
          .filter(scrolls)
          .map((element) => element.outerHTML.slice(0, 200)),
      };
    }),
  ).toEqual({ beyond: 0, blocks: [] });
}

test("shows a store with its numbers, charts, cards and columns", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await member.signIn();
  const store = await addStore(page, member);
  // A real image, which comes through the app alone.
  const image = await (await page.request.get("/icon/192")).body();
  const file = await send(
    page,
    "POST",
    `${store.at}/files?name=etikett.png`,
    image,
  );
  await filesScanned(member.workspace.id);
  const entries = `${store.at}/tables/${store.table.wines}/entries`;
  const { data } = await send<{
    data: { id: string; name: string; version: number }[];
  }>(page, "GET", entries);
  const [riesling] = data;
  await send(page, "PATCH", `${entries}/${riesling!.id}`, {
    version: riesling!.version,
    values: { [store.field.label]: [file.id] },
  });
  const app = await addLager(page, store);

  await page.goto(app.path);
  await expect(page).toHaveTitle("Heute – Lager");
  await expect(heading(page, "Heute")).toBeVisible();
  // Nothing of Buketz stands around it.
  await expect(
    page.getByRole("navigation", { name: "Hauptnavigation" }),
  ).toHaveCount(0);
  await expect(region(page, "Knappe Weine")).toContainText("2");
  await expect(region(page, "Wert im Lager")).toContainText(
    /6\.620,00\s€.*Lagerwert aus 5 Einträgen/,
  );
  const chart = region(page, "Bestand nach Rebsorte");
  await expect(chart).toContainText("Riesling");
  await expect(chart).toContainText("176");
  await expect(chart).toContainText("Ohne Angabe");
  // The form has a place and no word yet, in the page as in what the server sends.
  await expect(page.getByText("Bestellung erfassen")).toHaveCount(0);
  const boxes = await page.locator("[data-block]:visible").evaluateAll((all) =>
    all.map((one) => {
      const { left, top, width } = one.getBoundingClientRect();
      return [left, top, width].map(Math.round);
    }),
  );
  // Two numbers beside each other, and the chart below them as wide as seven of twelve columns.
  expect(boxes[0]![1]).toBe(boxes[1]![1]);
  expect(boxes[2]![0]).toBe(boxes[0]![0]);
  expect(boxes[2]![1]).toBeGreaterThan(boxes[0]![1]!);
  expect(boxes[2]![2]! / boxes[0]![2]!).toBeCloseTo(7 / 4, 1);

  const links = pages(page).getByRole("link");
  await expect(links).toHaveText([
    "Heute",
    "Weine",
    "Sortiment",
    "Bestellungen",
  ]);
  await expect(links.first()).toHaveAttribute("aria-current", "page");
  await hydrated(links.nth(2));
  await links.nth(2).focus();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Sortiment")).toBeVisible();
  await expect(page).toHaveURL(`${app.path}/${app.pages[2]!.id}`);
  await expect(links.nth(2)).toHaveAttribute("aria-current", "page");
  await expect(card(page, "Riesling vom Kalkstein")).toContainText(
    "Weingut Sander",
  );
  const picture = card(page, "Riesling vom Kalkstein").locator("img");
  await expect(picture).toHaveAttribute("src", /^\/api\/v1\/apps\//);
  await expect
    .poll(() =>
      picture.evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  const rows = page.getByRole("table", { name: "Bestandsliste" });
  await expect(rows.getByRole("rowheader")).toHaveText([
    /Riesling Spätlese/,
    /Riesling vom Kalkstein/,
    /Pinot Gris/,
    /Nebbiolo/,
    /Barbera/,
  ]);
  await expect(region(page, "Bestandsliste")).toContainText(
    "Bestand: Summe 231",
  );
  await rows.getByRole("button", { name: /Riesling Spätlese/ }).click();
  const values = page.getByRole("dialog", { name: "Riesling Spätlese" });
  await expect(values).toContainText(/Lagerwert\s*4\.000,00\s€/);
  await page.keyboard.press("Escape");
  await expect(values).toHaveCount(0);

  await links.nth(3).click();
  await expect(region(page, /^Bezahlt\s*2$/).getByRole("listitem")).toHaveText([
    "B-1039",
    "B-1040",
  ]);
  await expect(
    region(page, /^Versendet\s*1$/).getByRole("listitem"),
  ).toHaveText(["B-1045"]);
  await expect(region(page, /^Ohne Status\s*1$/)).toContainText("B-1048");

  await links.nth(1).click();
  await expect(heading(page, "Weine")).toBeVisible();
  await expect(page.getByRole("definition").first()).toHaveText(
    "Riesling vom Kalkstein",
  );
  await expect(
    page.getByRole("img", { name: "Etikett: etikett.png" }),
  ).toBeVisible();

  // Whoever sees the base goes back to it.
  await page.getByRole("link", { name: "App verlassen" }).click();
  await expect(page).toHaveURL(new RegExp(`/bases/${store.base}`));
});

test("is of use on a phone, where nothing but the page scrolls", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 760 });
  await member.signIn();
  const app = await addLager(page, await addStore(page, member));
  for (const { id, name } of app.pages) {
    await goTo(page, `${app.path}/${id}`);
    await expect(heading(page, name)).toBeVisible();
    // What lies further down is loaded once it comes near.
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await expectNoScrolling(page);
  }
  await goTo(page, app.path);
  await expect(region(page, "Wert im Lager")).toContainText("6.620,00");
  const lefts = await page
    .locator("[data-block]:visible")
    .evaluateAll((all) =>
      all.map((one) => Math.round(one.getBoundingClientRect().left)),
    );
  expect(new Set(lefts).size).toBe(1);
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expectNoScrolling(page);
});

test("loads 30 blocks as they come near, three at once, and has no navigation for a single page", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await member.signIn();
  const store = await addStore(page, member);
  const list = await store.addView("wines", "Liste", "list", {
    fields: [store.field.maker],
  });
  const app = await store.addApp("Übersicht", [
    free(
      "Alles",
      "wine",
      Array.from({ length: 30 }, (_, n) => ({
        ...frame((n % 2) * 6, Math.floor(n / 2) * 6, 6, 6),
        type: "view",
        viewId: list,
      })),
    ),
  ]);
  let running = 0;
  let most = 0;
  let count = 0;
  await page.route(/\/api\/v1\/apps\/.*\/entries/, async (route) => {
    count += 1;
    running += 1;
    most = Math.max(most, running);
    const response = await route.fetch();
    // Before the page has the answer and can ask for the next one.
    running -= 1;
    await route.fulfill({ response });
  });
  await page.goto(app.path);
  await expect(pages(page)).toHaveCount(0);
  const blocks = region(page, "Liste");
  await expect(blocks).toHaveCount(30);
  await expect(blocks.first()).toContainText("Barbera d’Asti");
  await expect(blocks.last()).toHaveAttribute("aria-busy", "true");
  expect(count).toBeLessThan(30);
  await blocks.last().scrollIntoViewIfNeeded();
  await expect(blocks.last()).toContainText("Barbera d’Asti");
  for (const block of await blocks.all()) {
    await block.scrollIntoViewIfNeeded();
    await expect(block).toContainText("Barbera d’Asti");
  }
  expect(count).toBe(30);
  expect(most).toBeLessThanOrEqual(3);

  // The connection breaks and comes back.
  await page.unroute(/\/api\/v1\/apps\/.*\/entries/);
  await page.route(/\/api\/v1\/apps\/.*\/entries/, (route) => route.abort());
  await reload(page);
  const first = blocks.first();
  // The browser comes back to where the page was scrolled to.
  await first.scrollIntoViewIfNeeded();
  await expect(first.getByRole("alert")).toContainText(
    "Prüfe deine Verbindung",
  );
  await page.unroute(/\/api\/v1\/apps\/.*\/entries/);
  await first.getByRole("button", { name: "Erneut versuchen" }).click();
  await expect(first).toContainText("Barbera d’Asti");
  await expect(first.getByRole("alert")).toHaveCount(0);
});

test("tells what is missing to whoever manages the base, and nobody else that it is", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  await send(page, "POST", `${store.at}/apps/${app.id}/access`, {
    accountId: colleague.userId,
    level: "view",
  });
  const worth = `${store.at}/tables/${store.table.wines}/fields/${store.field.worth}`;
  const { version } = await send(page, "GET", worth);
  await send(page, "DELETE", worth, undefined, version);

  await page.goto(app.path);
  const note = page.getByText("fehlt etwas");
  await hydrated(pages(page).getByRole("link").first());
  await note.click();
  await expect(
    page.getByText(
      "Seite „Heute“, Baustein 2, Ansicht „Wert im Lager“: Ein Feld gibt es nicht mehr.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("Seite „Weine“, Baustein 4, Feld", { exact: false }),
  ).toBeVisible();
  await expect(region(page, "Wert im Lager")).toHaveCount(0);

  const context = await browser.newContext({ baseURL: baseUrl });
  await colleague.signIn(context);
  const other = await context.newPage();
  const answers: string[] = [];
  other.on("response", async (response) => {
    if (/\/apps\/[0-9a-f-]{36}/.test(response.url())) {
      answers.push(await response.text().catch(() => ""));
    }
  });
  await other.goto(app.path);
  await expect(region(other, "Knappe Weine")).toContainText("2");
  await expect(region(other, "Bestand nach Rebsorte")).toContainText("176");
  await expect(region(other, "Wert im Lager")).toHaveCount(0);
  await expect(other.getByText("fehlt")).toHaveCount(0);
  answers.push(await (await context.request.get(app.path)).text());
  expect(answers.length).toBeGreaterThan(2);
  for (const answer of answers) {
    for (const word of [
      ...Object.values(SECRET),
      ...[store.base, store.table.wines, store.field.worth],
      ...["Wert im Lager", "Lagerwert", "fehlt etwas", "Verwalter"],
    ]) {
      expect(answer).not.toContain(word);
    }
  }
  // Not to the base, which does not exist for the colleague.
  await expect(
    other.getByRole("link", { name: "App verlassen" }),
  ).toHaveAttribute("href", `/workspaces/${member.workspace.id}/projekte`);
  await context.close();
});

test("does not exist for anybody without access, whatever the reason", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  const draft = await store.addApp("Entwurf", app.pages, false);
  const context = await browser.newContext({ baseURL: baseUrl });
  await colleague.signIn(context);
  const other = await context.newPage();
  const elsewhere = member.addWorkspace();
  const block = (app.pages[0]!.blocks as { id: string }[])[0]!.id;
  const unknown = `/workspaces/${member.workspace.id}/apps/${randomUUID()}`;

  const seen = async (path: string) => {
    const response = await other.goto(path);
    // The text can come in after the page has loaded.
    await expect(
      other.getByRole("heading", { name: "Nicht gefunden" }),
    ).toBeVisible();
    return [
      response!.status(),
      await other.title(),
      await other.locator("body").innerText(),
    ];
  };
  /** Page, entries and files are the same as those of an app that never was. */
  const expectNothing = async () => {
    const nothing = await seen(unknown);
    expect(nothing[0]).toBe(404);
    expect(nothing[2]).toContain("Nicht gefunden");
    for (const path of [
      app.path,
      `${app.path}/${app.pages[1]!.id}`,
      draft.path,
      app.path.replace(member.workspace.id, elsewhere.id),
    ]) {
      expect(await seen(path), path).toEqual(nothing);
    }
    const api = `/api/v1/apps/${app.id}/pages/${app.pages[0]!.id}/blocks/${block}`;
    for (const path of [
      `/api/v1/apps/${app.id}`,
      `${api}/chart`,
      `${api}/entries`,
      `${api}/entries/${randomUUID()}/files/${randomUUID()}/content`,
    ]) {
      const answer = await context.request.get(path);
      expect(answer.status(), path).toBe(404);
    }
  };

  // A member of the workspace who has nothing to do with the base.
  await expectNothing();
  const { id, version } = await send(
    page,
    "POST",
    `${store.at}/apps/${app.id}/access`,
    { accountId: colleague.userId, level: "view" },
  );
  colleague.becomeGuest();
  await goTo(other, app.path);
  await expect(region(other, "Knappe Weine")).toContainText("2");
  // Neither under another address nor with a page that is none.
  const nothing = await seen(unknown);
  for (const path of [
    app.path.replace(member.workspace.id, elsewhere.id),
    `${app.path}/${partId()}`,
    draft.path,
  ]) {
    expect(await seen(path), path).toEqual(nothing);
  }
  await send(
    page,
    "DELETE",
    `${store.at}/apps/${app.id}/access/${id}`,
    undefined,
    version,
  );
  await expectNothing();

  // Somebody of another workspace, who may see everything there.
  const role = `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'admin')`;
  sql(`DELETE FROM app.project_member WHERE user_id = '${colleague.userId}';
DELETE FROM app.workspace_member WHERE user_id = '${colleague.userId}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${elsewhere.id}', '${colleague.userId}', ${role});`);
  await expectNothing();
  sql(
    `DELETE FROM app.workspace_member WHERE user_id = '${colleague.userId}';`,
  );
  await expectNothing();

  // Deleted, it is the same for whoever manages the base.
  expect((await page.goto(app.path))!.status()).toBe(200);
  const { management } = await send<{ management: { version: number } }>(
    page,
    "GET",
    `${store.at}/apps/${app.id}`,
  );
  await send(
    page,
    "DELETE",
    `${store.at}/apps/${app.id}`,
    undefined,
    management.version,
  );
  for (const path of [app.path, draft.path, unknown]) {
    expect((await page.goto(path))!.status(), path).toBe(404);
    await expect(
      page.getByRole("heading", { name: "Nicht gefunden" }),
    ).toBeVisible();
  }
  await context.close();
});
