import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { createBaseApp, publishBaseApp } from "@/lib/apps";
import { createBaseAutomation } from "@/lib/automations";
import type { AppDocument } from "@/lib/apps/format";
import { appsEndpoints } from "@/lib/api/endpoints/apps";
import { createBlockId } from "@/lib/pages/format/ids";
import {
  got,
  ids,
  manager,
  newBase,
  newTable,
  send,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./bases-papierkorb-daten";

// Apps over the API, called by agents with their tokens. What is not about it is made below it.
vi.mock("@/lib/db", async () => import("./psql-db"));

beforeAll(setUp);
afterAll(tearDown);

type Json = Record<string, unknown> & { id: string; version: number };
type Method = Parameters<typeof send>[0];
const WITHOUT_MANAGING = ["editor", "reader"] as const;
const WITHOUT_ACCESS = ["plain", "stranger", "outsider"] as const;

async function answered(response: Response, status: number, about: string) {
  const text = await response.text();
  expect(response.status, `${about}: ${text}`).toBe(status);
  return JSON.parse(text);
}
/** The answer to the manager. One about apps has to be just what the description says. */
async function ask<T = Json>(
  method: Method,
  path: string,
  body?: object,
  version?: number,
): Promise<T> {
  const response = await send(method, path, "manager", body, version);
  const answer = await answered(
    response,
    response.status === 201 ? 201 : 200,
    `${method} ${path}`,
  );
  const [bare] = `/api/v1${path}`.split("?");
  const endpoint = appsEndpoints.find(
    (one) =>
      one.method === method &&
      new RegExp(`^${one.path.replace(/\{\w+\}/g, "[^/]+")}$`).test(bare!),
  );
  if (endpoint) {
    const described = endpoint.responses[
      response.status as 200 | 201
    ] as z.ZodType;
    expect(described.parse(answer), path).toEqual(answer);
  }
  return answer as T;
}
/** The error to whoever asks. */
async function refused(
  status: number,
  code: string,
  ...[method, path, who, body, version]: Parameters<typeof send>
) {
  const { error } = await answered(
    await send(method, path, who, body, version),
    status,
    `${who} ${method} ${path}`,
  );
  expect(error.code, `${who} ${method} ${path}`).toBe(code);
  return error;
}
/** No agent makes a rule, only a person. */
const buttonRule = async (
  base: string,
  input: Parameters<typeof createBaseAutomation>[2],
) =>
  got(await createBaseAutomation(manager, base, input), "created").automation;
const word = (what: string) => `${what}${randomUUID().slice(0, 8)}`;
const frame = (x: number, y: number, w: number, h: number) => ({
  id: createBlockId(),
  x,
  y,
  w,
  h,
});
const page = (name: string, more: object = {}) => ({
  id: createBlockId(),
  name,
  kind: "free",
  blocks: [{ ...frame(0, 0, 12, 1), type: "text", text: name }],
  ...more,
});

describe("an agent", () => {
  it("builds and publishes the app of a store over the API alone", async () => {
    const base = await ask("POST", `/workspaces/${ws.own}/bases`, {
      name: "Weinkeller",
    });
    const at = `/bases/${base.id}`;
    const table = async (name: string) => {
      const { id } = await ask("POST", `${at}/tables`, { name });
      const path = `${at}/tables/${id}`;
      const fields = await ask<{ data: Json[] }>("GET", `${path}/fields`);
      return { id, path, name: fields.data[0]!.id };
    };
    type Table = Awaited<ReturnType<typeof table>>;
    const field = async (of: Table, name: string, type: string, more = {}) =>
      (await ask("POST", `${of.path}/fields`, { name, type, ...more })).id;
    const view = async (of: Table, name: string, options: object) => {
      const { id, version } = await ask("POST", `${of.path}/views`, {
        name,
        presentation: "table",
        options,
      });
      await ask("PATCH", `${of.path}/views/${id}`, { version, shared: true });
      return id;
    };

    const wines = await table("Weine");
    const orders = await table("Bestellungen");
    const maker = await field(wines, "Weingut", "text");
    const year = await field(wines, "Jahrgang", "number");
    const stock = await field(wines, "Bestand", "number");
    const bottles = await field(orders, "Flaschen", "number");
    const due = await field(orders, "Liefertermin", "date");
    const ordered = await field(orders, "Bestellt am", "date");
    const state = await field(orders, "Status", "single_select");
    const open = await ask("POST", `${orders.path}/fields/${state}/options`, {
      name: "offen",
      color: "gray",
    });
    const wine = await field(orders, "Wein", "link", {
      link: {
        kind: "entry",
        tableId: wines.id,
        otherSide: { name: "Bestellungen" },
      },
    });
    const { data } = await ask<{ data: (Json & { name: string })[] }>(
      "GET",
      `${wines.path}/fields`,
    );
    const back = data.find(({ name }) => name === "Bestellungen")!.id;
    const counted = await field(wines, "Bestand gezählt", "button", {
      label: "Auf null setzen",
    });
    const rule = await buttonRule(base.id, {
      trigger: {
        type: "entry.button_pressed",
        tableId: wines.id,
        fieldId: counted,
      },
      action: { type: "set_field", fieldId: stock, value: 0 },
    });
    const total = await view(wines, "Flaschen im Lager", {
      summaries: { [stock]: "sum" },
    });
    const low = await view(wines, "Knapp", {
      fields: [maker, stock],
      filter: {
        conditions: [{ fieldId: stock, comparison: "lt", values: [12] }],
      },
      sort: [{ fieldId: stock, descending: false }],
    });
    const waiting = await view(orders, "Offene Bestellungen", {
      filter: {
        conditions: [{ fieldId: state, comparison: "eq", values: [open.id] }],
      },
    });

    const document = {
      version: 1,
      pages: [
        {
          id: createBlockId(),
          name: "Heute",
          symbol: "layout-dashboard",
          kind: "free",
          blocks: [
            { ...frame(0, 0, 4, 2), type: "view", viewId: total },
            { ...frame(0, 2, 7, 7), type: "view", viewId: low },
            {
              ...frame(7, 2, 5, 7),
              type: "form",
              tableId: orders.id,
              title: "Bestellung erfassen",
              fields: [
                { fieldId: orders.name, required: true },
                { fieldId: wine },
                { fieldId: bottles, label: "Anzahl Flaschen" },
                { fieldId: due },
              ],
              presets: [
                { fieldId: ordered, computed: "today" },
                { fieldId: state, value: open.id },
              ],
              thanks: "Die Bestellung ist eingetragen.",
            },
          ],
        },
        {
          id: createBlockId(),
          name: "Weine",
          symbol: "wine",
          kind: "list",
          tableId: wines.id,
          subtitleFieldId: maker,
          blocks: [
            {
              ...frame(0, 0, 8, 2),
              type: "field",
              fieldId: wines.name,
              large: true,
            },
            { ...frame(8, 0, 4, 2), type: "field", fieldId: year },
            {
              ...frame(0, 2, 4, 2),
              type: "field",
              fieldId: stock,
              editable: true,
            },
            {
              ...frame(4, 2, 4, 1),
              type: "button",
              ruleId: rule.id,
              label: "Leer melden",
            },
            { ...frame(0, 6, 12, 4), type: "linked", fieldId: back },
          ],
        },
        {
          id: createBlockId(),
          name: "Bestellungen",
          kind: "free",
          blocks: [
            {
              ...frame(0, 0, 12, 10),
              type: "view",
              viewId: waiting,
              editable: [state],
            },
          ],
        },
      ],
    };
    const app = await ask<Json & { management: Record<string, unknown> }>(
      "POST",
      `${at}/apps`,
      { name: "Lager", icon: "wine", color: "#8C2F3F", document },
    );
    expect(app).toMatchObject({
      name: "Lager",
      description: "",
      icon: "wine",
      color: "#8c2f3f",
      publishedAt: null,
      management: {
        version: 1,
        draftVersion: 1,
        published: null,
        createdBy: ids.manager,
        createdByToken: expect.any(String),
      },
    });
    const its = `${at}/apps/${app.id}`;
    expect(await ask("GET", `${its}/draft`)).toMatchObject({
      document,
      version: 1,
      gaps: [],
    });
    expect(await ask("POST", `${its}/publish`, { version: 1 })).toEqual({
      number: 1,
      isNew: true,
      gaps: [],
    });
    // The same once more, with the version in the header.
    expect(await ask("POST", `${its}/publish`, {}, 1)).toEqual({
      number: 1,
      isNew: false,
      gaps: [],
    });
    const { data: listed } = await ask<{ data: Json[] }>("GET", `${at}/apps`);
    expect(listed).toEqual([
      { id: app.id, name: "Lager", publishedAt: expect.any(String) },
    ]);
    const seen = await ask<{
      document: AppDocument;
      views: Record<string, { name: string }>;
    }>("GET", `${its}/published`);
    expect(seen.document.pages.map(({ name }) => name)).toEqual([
      "Heute",
      "Weine",
      "Bestellungen",
    ]);
    expect(Object.keys(seen.views).sort()).toEqual(
      [total, low, waiting].sort(),
    );
    expect(JSON.stringify(seen)).not.toMatch(/presets|comparison/);
    expect(await ask("GET", `${its}/versions`)).toMatchObject({
      data: [
        {
          number: 1,
          publishedBy: {
            type: "agent",
            tokenName: "Agent manager",
            account: { id: ids.manager },
          },
        },
      ],
      nextCursor: null,
    });
    expect(await ask("GET", `${its}/versions/1`)).toMatchObject({
      number: 1,
      document,
      gaps: [],
    });
  });

  it("binds a button to a rule, which others see without the rule", async () => {
    const base = await newBase("Knopf", { reader: "viewer" });
    const at = `/bases/${base}`;
    const wines = await newTable(base, "Weine");
    const other = await newTable(base, "Kunden");
    const path = `${at}/tables/${wines.id}`;
    const field = (name: string, type: string) =>
      ask("POST", `${path}/fields`, { name, type });
    const stock = await field("Bestand", "number");
    const pressed = await field("Leer", "button");
    const rule = await buttonRule(base, {
      trigger: {
        type: "entry.button_pressed",
        tableId: wines.id,
        fieldId: pressed.id,
      },
      action: { type: "set_field", fieldId: stock.id, value: 0 },
    });
    const button = {
      ...frame(0, 0, 3, 1),
      type: "button",
      ruleId: rule.id,
      label: "Leer",
    };
    const sent = (more: object) => ({
      name: "Lager",
      document: {
        version: 1,
        pages: [page("P", { blocks: [button], ...more })],
      },
    });
    // It is about an entry of its table: the one that is chosen there, or its own.
    for (const [where, gap] of [
      [{}, { part: "entry", reason: "missing" }],
      [
        { kind: "list", tableId: other.id },
        { part: "rule", reason: "unfit" },
      ],
    ] as const) {
      expect(
        await refused(
          400,
          "invalid_bindings",
          "POST",
          `${at}/apps`,
          "manager",
          sent(where),
        ),
      ).toMatchObject({
        appGaps: [{ blockId: button.id, ...gap }],
      });
    }
    const app = await ask(
      "POST",
      `${at}/apps`,
      sent({ kind: "list", tableId: wines.id }),
    );
    const its = `${at}/apps/${app.id}`;
    await ask("POST", `${its}/publish`, { version: 1 });
    const seen = async () => {
      const path = `${its}/published`;
      const { document } = await answered(
        await send("GET", path, "reader"),
        200,
        path,
      );
      return document.pages[0].blocks;
    };
    expect(await seen()).toEqual([button]);

    const gone = `${path}/fields/${pressed.id}`;
    expect(await ask("GET", `${gone}/deletion-preview`)).toMatchObject({
      appCount: 1,
    });
    await ask("DELETE", gone, undefined, pressed.version);
    expect(await seen()).toEqual([]);
    expect(await ask("GET", `${its}/draft`)).toMatchObject({
      gaps: [{ blockId: button.id, part: "rule", reason: "missing" }],
    });
  });

  it("changes, copies, deletes and restores an app, each on its version", async () => {
    const base = await newBase("Werkstatt");
    const at = `/bases/${base}/apps`;
    const names = async () =>
      (await ask<{ data: (Json & { name: string })[] }>("GET", at)).data.map(
        ({ name }) => name,
      );
    const first = await ask("POST", at, { name: "Eins" });
    const its = `${at}/${first.id}`;
    await ask("POST", at, { name: "Zwei" });
    const document = { version: 1, pages: [page("Alt")] };
    expect(await ask("PUT", `${its}/draft`, { version: 1, document })).toEqual({
      version: 2,
      gaps: [],
    });
    await ask("POST", `${its}/publish`, { version: 2 });
    await ask("PUT", `${its}/draft`, {
      version: 2,
      document: { version: 1, pages: [] },
    });
    expect(
      await refused(409, "version_conflict", "PUT", `${its}/draft`, "manager", {
        version: 2,
        document,
      }),
    ).toMatchObject({ currentVersion: 3 });
    expect(
      await ask("POST", `${its}/versions/1/restore`, { version: 3 }),
    ).toEqual({ version: 4, gaps: [] });
    expect(await ask("GET", `${its}/draft`)).toMatchObject({ document });

    await ask("POST", `${its}/duplicate`, { name: "Kopie" });
    expect(await names()).toEqual(["Eins", "Kopie", "Zwei"]);
    expect(
      await ask("PATCH", its, { version: 1, name: "Neu", after: null }),
    ).toMatchObject({ name: "Neu", management: { version: 1 + 1 } });
    await refused(409, "version_conflict", "PATCH", its, "manager", {
      version: 1,
      name: "x",
    });
    await refused(
      409,
      "version_conflict",
      "DELETE",
      its,
      "manager",
      undefined,
      1,
    );
    const gone = await ask("DELETE", its, undefined, 2);
    expect(gone).toMatchObject({ kind: "app", name: "Neu", version: 3 });
    expect(await names()).toEqual(["Kopie", "Zwei"]);
    await refused(404, "not_found", "GET", its);
    expect(await ask("GET", `/bases/${base}/trash?kind=app`)).toMatchObject({
      data: [{ id: first.id }],
    });
    await refused(
      409,
      "version_conflict",
      "POST",
      `${its}/restore`,
      "manager",
      {
        version: 2,
      },
    );
    expect(
      await ask("POST", `${its}/restore`, { version: gone.version }),
    ).toMatchObject({ name: "Neu", publishedAt: expect.any(String) });
    expect(await names()).toEqual(["Neu", "Kopie", "Zwei"]);
  });

  it("is told by page and block what is wrong with a document", async () => {
    const base = await newBase("Fehler");
    const table = await newTable(base, "T");
    const at = `/bases/${base}/apps`;
    const { id } = await ask("POST", at, { name: "x" });
    const attempts = [
      ["POST", at, { name: "y" }],
      ["PUT", `${at}/${id}/draft`, { version: 1 }],
    ] as const;
    const wrong = page("Falsch", {
      blocks: [
        { ...frame(0, 0, 6, 2), type: "text", text: "a" },
        { ...frame(3, 1, 6, 2), type: "text", text: "b" },
      ],
    });
    const unbound = page("Ungebunden", {
      kind: "list",
      tableId: table.id,
      blocks: [
        { ...frame(0, 0, 6, 2), type: "field", fieldId: randomUUID() },
        {
          ...frame(6, 0, 6, 2),
          type: "button",
          ruleId: randomUUID(),
          label: "Los",
        },
      ],
    });
    const sent = (pages: object[]) => ({ document: { version: 1, pages } });
    for (const [method, path, body] of attempts) {
      const ask = (more: object) =>
        [method, path, "manager", { ...body, ...more }] as const;
      expect(
        await refused(400, "invalid_app", ...ask(sent([wrong]))),
      ).toMatchObject({
        field: "document",
        appIssues: [
          {
            pageId: wrong.id,
            blockId: wrong.blocks[1]!.id,
            path: "pages.0.blocks.1",
          },
        ],
      });
      expect(
        await refused(400, "invalid_bindings", ...ask(sent([unbound]))),
      ).toMatchObject({
        field: "document",
        appGaps: [
          {
            pageId: unbound.id,
            blockId: unbound.blocks[0]!.id,
            part: "field",
            reason: "missing",
          },
          {
            pageId: unbound.id,
            blockId: unbound.blocks[1]!.id,
            part: "rule",
            reason: "missing",
          },
        ],
      });
      for (const document of [null, [], { version: 2, pages: [] }]) {
        await refused(400, "invalid_app", ...ask({ document }));
      }
    }
    await refused(
      400,
      "invalid_request",
      "PUT",
      `${at}/${id}/draft`,
      "manager",
      {
        version: 1,
      },
    );
    for (const [body, field] of [
      [{ name: " " }, "name"],
      [{ name: "x", icon: "nirgends" }, "icon"],
      [{ name: "x", color: "rot" }, "color"],
      [{ name: "x", theme: "dark" }, "theme"],
    ] as const) {
      expect(
        await refused(400, "invalid_request", "POST", at, "manager", body),
      ).toMatchObject({ field });
    }
    await refused(400, "invalid_after", "PATCH", `${at}/${id}`, "manager", {
      version: 1,
      after: id,
    });
    expect(await ask("GET", at)).toMatchObject({ data: [{ id }] });
  });
});

describe("whoever does not manage the base", () => {
  it("notices nothing of a change that is not published, in no answer", async () => {
    const base = await newBase("Still", { editor: "editor", reader: "viewer" });
    const table = await newTable(base, "Tabelle");
    const [name, fresh, inside] = [word("lager"), word("neu"), word("umbau")];
    const document = { version: 1, pages: [page("Alt")] };
    const at = `/bases/${base}/apps`;
    const app = got(
      await createBaseApp(manager, base, { name, document }),
      "created",
    ).app;
    got(
      await publishBaseApp(manager, base, app.id, { version: 1 }),
      "published",
    );
    const { nextCursor } = await ask<{ nextCursor: string }>(
      "GET",
      `/workspaces/${ws.own}/changes`,
    );
    const everything = Object.fromEntries(
      WITHOUT_MANAGING.map((who) => [who, ""]),
    ) as Record<Name, string>;
    const look = async (who: Name) => {
      const answers: string[] = [];
      for (const path of [
        `/bases/${base}`,
        at,
        `${at}?fields=id,name,description,icon,color,publishedAt,management`,
        `${at}/${app.id}`,
        `${at}/${app.id}/published`,
        `${at}/${app.id}/draft`,
        `${at}/${app.id}/versions`,
        `${at}/${app.id}/versions/1`,
        `/bases/${base}/trash`,
        `/bases/${base}/trash?kind=app`,
        `/bases/${base}/tables/${table.id}/deletion-preview`,
        `/search?kind=base_app&place=${base}&fields=id,title,excerpt,updatedOn,updatedAt,person`,
        `/search?state=deleted&place=${base}`,
        ...[name, fresh, inside].flatMap((q) => [
          `/search?q=${q}`,
          `/search?q=contains:${q.slice(1)}`,
          `/search?q=${q}&state=deleted`,
        ]),
        `/workspaces/${ws.own}/changes?after=${nextCursor}`,
      ]) {
        const response = await send("GET", path, who);
        const { data, ...rest } = await response.json();
        // The cursor of the changes is another one each time.
        const said = path.includes("/changes") ? { data } : { data, ...rest };
        answers.push(`${path} ${response.status} ${JSON.stringify(said)}`);
      }
      return answers.join("\n");
    };
    for (const who of WITHOUT_MANAGING) {
      everything[who] = await look(who);
      expect(everything[who]).toContain(`${at}/${app.id} 200`);
      expect(everything[who]).toContain(`${at}/${app.id}/draft 403`);
    }

    // A new app, the draft of the one they use, what is held back in it, a name before it is published, and the trash.
    const hidden = await ask("POST", at, {
      name: fresh,
      document: { version: 1, pages: [page(inside)] },
    });
    await ask("PATCH", `${at}/${hidden.id}`, { version: 1, after: null });
    const { version } = await ask("PUT", `${at}/${app.id}/draft`, {
      version: 1,
      document: {
        version: 1,
        pages: [...document.pages, page(inside, { visibleTo: [] })],
      },
    });
    await ask("POST", `${at}/${app.id}/publish`, { version });
    const copy = await ask("POST", `${at}/${app.id}/duplicate`, {
      name: `${fresh} Kopie`,
    });
    await ask("DELETE", `${at}/${copy.id}`, undefined, 1);
    for (const who of WITHOUT_MANAGING) {
      expect(await look(who), who).toBe(everything[who]);
    }
    const seen = await look("manager");
    for (const said of [inside, hidden.id, copy.id]) {
      expect(seen).toContain(said);
    }
  });

  it("is refused by every operation, whether there is such an app or not", async () => {
    const base = await newBase("Rechte", {
      editor: "editor",
      reader: "viewer",
    });
    const make = async (name: string) =>
      got(await createBaseApp(manager, base, { name }), "created").app.id;
    const [seen, hidden] = [await make("Sichtbar"), await make("Entwurf")];
    got(await publishBaseApp(manager, base, seen, { version: 1 }), "published");
    const at = `/bases/${base}/apps`;
    const version = { version: 1 };
    const empty = { version: 1, pages: [] };
    const guarded: [Method, string, object?, number?][] = [
      ["PATCH", "", { ...version, name: "x" }],
      ["DELETE", "", undefined, 1],
      ["POST", "/restore", version],
      ["POST", "/duplicate", { name: "x" }],
      ["GET", "/draft"],
      ["PUT", "/draft", { ...version, document: empty }],
      ["POST", "/publish", version],
      ["GET", "/versions"],
      ["GET", "/versions/1"],
      ["POST", "/versions/1/restore", version],
    ];
    const open = ["", "/published"];
    // With the list, the creation and the pages from templates, which apps-vorlagen.test.ts is about, those are all.
    expect(guarded.length + open.length + 3).toBe(appsEndpoints.length);
    const messages = new Set<string>();
    for (const id of [seen, hidden, randomUUID()]) {
      for (const [method, path, body, header] of guarded) {
        for (const who of WITHOUT_MANAGING) {
          const { message } = await refused(
            403,
            "forbidden",
            ...([method, `${at}/${id}${path}`, who, body, header] as const),
          );
          messages.add(message);
        }
        for (const who of WITHOUT_ACCESS) {
          await refused(
            404,
            "not_found",
            ...([method, `${at}/${id}${path}`, who, body, header] as const),
          );
        }
      }
      for (const path of open) {
        for (const who of [...WITHOUT_MANAGING, ...WITHOUT_ACCESS] as const) {
          const { status } = await send("GET", `${at}/${id}${path}`, who);
          const sees = id === seen && who !== "plain" && who !== "stranger";
          expect(status, `${who} ${path}`).toBe(
            sees && who !== "outsider" ? 200 : 404,
          );
        }
      }
    }
    expect(messages.size).toBe(1);
    for (const who of WITHOUT_MANAGING) {
      await refused(403, "forbidden", "POST", at, who, { name: "x" });
      const { data } = await (await send("GET", at, who)).json();
      expect(data).toMatchObject([{ id: seen, name: "Sichtbar" }]);
    }
    for (const who of WITHOUT_ACCESS) {
      await refused(404, "not_found", "POST", at, who, { name: "x" });
      await refused(404, "not_found", "GET", at, who);
    }
    expect(
      sql(
        `SELECT string_agg(name || ' ' || version, ', ' ORDER BY position) FROM app.base_app WHERE base_id = '${base}'`,
      ),
    ).toBe("Sichtbar 1, Entwurf 1");
  });
});
