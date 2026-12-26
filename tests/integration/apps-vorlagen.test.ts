import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  createAppPage,
  createBaseApp,
  getBaseAppDraft,
  listTemplateTables,
  publishBaseApp,
} from "@/lib/apps";
import type { AppPage } from "@/lib/apps/format";
import { changeBase, getBase, listBaseViews, protectBase } from "@/lib/bases";
import {
  actor,
  addField,
  got,
  manager,
  newBase,
  newTable,
  send,
  setUp,
  tearDown,
  type Table,
} from "./bases-papierkorb-daten";

// Pages of apps that are filled with the fields of a table, and the views that the base gets for them.
vi.mock("@/lib/db", async () => import("./psql-db"));

const WITHOUT_MANAGING = ["editor", "reader"] as const;
const WITHOUT_ACCESS = ["plain", "stranger", "outsider"] as const;

let base: string;
let wines: Table;
const field: Record<string, string> = {};

const viewsOf = async (table: Table, who = manager) =>
  (await listBaseViews(who, table.base, table.id, { limit: 200, after: null }))!
    .items;
const answered = async (response: Response, status: number, about: string) => {
  const text = await response.text();
  expect(response.status, `${about}: ${text}`).toBe(status);
  return JSON.parse(text);
};
/** Stored in an app of its own and published, nothing in it leads nowhere. */
async function works(page: AppPage) {
  const { app } = got(
    await createBaseApp(manager, base, {
      name: page.name,
      document: { version: 1, pages: [page] },
    }),
    "created",
  );
  expect(
    got(
      await publishBaseApp(manager, base, app.id, { version: 1 }),
      "published",
    ).gaps,
  ).toEqual([]);
}

beforeAll(async () => {
  setUp();
  base = await newBase("Keller", { editor: "editor", reader: "viewer" });
  wines = await newTable(base, "Weine");
  for (const [name, type] of [
    ["Weingut", "text"],
    ["Bestand", "number"],
    ["Rebsorte", "single_select"],
    ["Etikett", "file"],
  ] as const) {
    field[name] = (await addField(wines, { name, type })).id;
  }
}, 120_000);
afterAll(tearDown);

it("makes an app whose first page shows the wines, over the API", async () => {
  const app = await answered(
    await send("POST", `/bases/${base}/apps`, "manager", {
      name: "Lager",
      page: { template: "details", name: "Weine", tableId: wines.id },
    }),
    201,
    "app",
  );
  const { document, gaps } = got(
    await getBaseAppDraft(manager, base, app.id),
    "ok",
  ).draft;
  expect(gaps).toEqual([]);
  expect(document.pages).toMatchObject([
    {
      ...{ name: "Weine", kind: "list", tableId: wines.id },
      subtitleFieldId: field.Weingut,
      blocks: [
        { fieldId: field.Etikett },
        { fieldId: wines.name, large: true },
        { fieldId: field.Weingut },
        { fieldId: field.Bestand },
        { fieldId: field.Rebsorte },
      ],
    },
  ]);
  expect(await viewsOf(wines)).toEqual([]);

  const refused = await answered(
    await send("POST", `/bases/${base}/apps`, "manager", {
      name: "Beides",
      page: { template: "empty", name: "Leer" },
      document: { version: 1, pages: [] },
    }),
    400,
    "both",
  );
  expect(refused.error.field).toBe("page");
});

it("gives the base the views of a page once, shared with everybody who sees it", async () => {
  for (const template of ["dashboard", "gallery", "board"] as const) {
    const ask = async () =>
      (
        await answered(
          await send("POST", `/bases/${base}/app-pages`, "manager", {
            ...{ template, name: template, tableId: wines.id },
          }),
          201,
          template,
        )
      ).page as AppPage;
    const page = await ask();
    const views = await viewsOf(wines, actor("reader"));
    const shown = page.blocks.map((block) =>
      block.type === "view" ? block.viewId : null,
    );
    expect(views.map(({ id }) => id)).toEqual(expect.arrayContaining(shown));
    await works(page);

    const again = await ask();
    expect(again.id).not.toBe(page.id);
    expect(
      again.blocks.map((block) => "viewId" in block && block.viewId),
    ).toEqual(shown);
    expect(await viewsOf(wines)).toHaveLength(views.length);
  }
  expect((await viewsOf(wines)).map(({ name }) => name)).toEqual([
    ...["Anzahl", "Summe Bestand", "Einträge nach Rebsorte"],
    ...["Alle Einträge", "Karten", "Nach Rebsorte"],
  ]);
});

it("fills a table that has nothing but names, and one with 60 fields", async () => {
  const bare = await newTable(base, "Kunden");
  const wide = await newTable(base, "Viel");
  for (let n = 0; n < 59; n++) {
    await addField(wide, {
      name: `Feld ${n}`,
      type: n % 2 ? "number" : "text",
    });
  }
  for (const { id } of [bare, wide]) {
    for (const template of ["details", "dashboard", "form", "empty"] as const) {
      const input = { template, name: template, tableId: id };
      const { page } = got(
        await createAppPage(manager, base, input),
        "created",
      );
      expect(page.blocks.length).toBeLessThanOrEqual(11);
      await works(page);
    }
  }
  await addField(bare, {
    name: "Wein",
    type: "link",
    link: { kind: "entry", tableId: wines.id, multiple: false },
  });
  const form = {
    template: "form",
    name: "Erfassen",
    tableId: bare.id,
  } as const;
  const { page } = got(await createAppPage(manager, base, form), "created");
  expect(page.blocks).toMatchObject([
    { type: "form", fields: [{ fieldId: bare.name }, {}] },
  ]);
  await works(page);
  const lacks = { gallery: "image", board: "lanes" };
  expect(await listTemplateTables(manager, base)).toEqual([
    { id: wines.id, name: "Weine", lacks: {} },
    { id: bare.id, name: "Kunden", lacks },
    { id: wide.id, name: "Viel", lacks },
  ]);
  const views = await viewsOf(bare);
  for (const [template, lack] of Object.entries(lacks)) {
    const { error } = await answered(
      await send("POST", `/bases/${base}/app-pages`, "manager", {
        ...{ template, name: "Seite", tableId: bare.id },
      }),
      400,
      template,
    );
    expect(error.code).toBe("unfit_table");
    expect(error.message).toContain(lack === "image" ? "file" : "person");
  }
  expect(await viewsOf(bare)).toEqual(views);
}, 120_000);

it("takes no table of another base, and tells nothing of it", async () => {
  const other = await newTable(await newBase("Anderswo"), "Geheim");
  for (const tableId of [other.id, randomUUID(), undefined]) {
    const { error } = await answered(
      await send("POST", `/bases/${base}/app-pages`, "manager", {
        ...{ template: "dashboard", name: "Seite", tableId },
      }),
      400,
      String(tableId),
    );
    expect(error.code).toBe("unknown_table");
  }
  expect(await viewsOf(other)).toEqual([]);
});

it("adds nothing to a locked base, but makes what needs no new view", async () => {
  const table = await newTable(base, "Gesperrt");
  got(await protectBase(manager, base, "locked"), "changed");
  const make = (template: string, tableId: string) =>
    send("POST", `/bases/${base}/apps`, "manager", {
      name: "Gesperrt",
      page: { template, name: "Seite", tableId },
    });
  const { error } = await answered(
    await make("dashboard", table.id),
    409,
    "locked",
  );
  expect(error.code).toBe("base_locked");
  expect(await viewsOf(table)).toEqual([]);
  await answered(await make("details", table.id), 201, "details");
  // The base has its views already.
  await answered(await make("dashboard", wines.id), 201, "dashboard");
  got(await protectBase(manager, base, "none"), "changed");
});

it("is only for those who manage the base while it is not archived", async () => {
  const table = await newTable(base, "Proben");
  const page = {
    ...{ template: "dashboard", name: "Zahlen", tableId: table.id },
  } as const;
  const refused = async (who: Parameters<typeof send>[2], status: number) => {
    for (const [path, body] of [
      ["app-pages", page],
      ["apps", { name: "App", page }],
    ] as const) {
      await answered(
        await send("POST", `/bases/${base}/${path}`, who, body),
        status,
        `${who} ${path}`,
      );
    }
  };
  for (const who of WITHOUT_MANAGING) await refused(who, 403);
  for (const who of WITHOUT_ACCESS) await refused(who, 404);
  for (const who of [...WITHOUT_MANAGING, ...WITHOUT_ACCESS]) {
    expect(await listTemplateTables(actor(who), base), who).toEqual([]);
  }
  const { version } = (await getBase(manager, base))!;
  got(await changeBase(manager, base, { version, archived: true }), "changed");
  await refused("manager", 409);
  expect(await viewsOf(table)).toEqual([]);
});
