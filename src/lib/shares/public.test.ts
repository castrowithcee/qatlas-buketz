import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  publicAddresses,
  publicFilePath,
  publicSharePath,
} from "@/lib/auth/routes";

const asked: [string, unknown[] | undefined][] = [];
let answers: Record<string, unknown[]> = {};
let isExhausted = false;
vi.mock("@/lib/db", () => ({
  withPublicPool: async (fn: () => unknown) => {
    if (isExhausted) throw new Error("timeout exceeded when trying to connect");
    return fn();
  },
  withTransaction: (fn: (client: object) => unknown) =>
    fn({
      query: async (text: string, values?: unknown[]) => {
        asked.push([text, values]);
        const name = /app\.\w+/.exec(text)?.[0] ?? "";
        return { rows: answers[name] ?? [] };
      },
    }),
}));
vi.stubEnv("PUBLIC_URL", "http://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
const { getPublicDownload, getPublicSite, getPublicSymbol } =
  await import("./public");
const { isPublicSearchable } = await import("./public-access");

const TOKEN = "t".repeat(32);
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const leaf = { icon: null, color: null, imageId: null };
const tree = {
  name: null,
  pages: [
    { id: id(1), parentId: null, title: "Hilfe", ...leaf },
    { id: id(2), parentId: id(1), title: "Bruch", ...leaf, color: "#112233" },
  ],
};
const text = (kind: string, target: string) => ({
  type: "paragraph",
  content: [{ type: "reference", attrs: { kind, target } }],
});
const content = JSON.stringify({
  formatVersion: 1,
  type: "doc",
  content: [
    text("page", id(2)),
    text("page", id(3)),
    { type: "file", attrs: { file: id(4) } },
    { type: "file", attrs: { file: id(5) } },
  ],
});
const files = [
  { id: id(4), name: "plan.txt", state: "unscanned" },
  { id: id(5), name: null, state: null },
];

beforeEach(() => {
  asked.length = 0;
  isExhausted = false;
  answers = {
    "app.read_public_tree": [{ tree }],
    "app.read_public_page": [{ title: "Hilfe", content, files }],
  };
});

describe("a public page", () => {
  it("is read without an account and shows what is public with it", async () => {
    const site = await getPublicSite(TOKEN, null);
    expect(asked[0]![0]).toBe("SET TRANSACTION READ ONLY");
    expect(asked[1]![1]).toEqual([
      "buketz.acting_account",
      "buketz.acting_token",
    ]);
    // Without an ID the first one.
    expect(asked.at(-1)![1]).toEqual([TOKEN, id(1)]);
    expect(site).toEqual({
      name: null,
      pages: [
        { id: id(1), parentId: null, title: "Hilfe", symbol: null, depth: 0 },
        {
          id: id(2),
          parentId: id(1),
          title: "Bruch",
          symbol: { icon: null, color: "#112233", imageId: null },
          depth: 1,
        },
      ],
      page: { id: id(1), title: "Hilfe", body: expect.anything() },
    });
    const { body } = site!.page!;
    if (body.status !== "ok") throw new Error(body.status);
    const file = publicFilePath(TOKEN, id(1), id(4));
    expect(body.html).toContain(
      `<a href="${publicSharePath(TOKEN, id(2))}">Bruch</a>`,
    );
    expect(body.html).toContain(`<a href="${file}">plan.txt</a>`);
    expect(body.html).toContain("Ungeprüft");
    expect(body.html).toContain(
      '<p><span data-block="withheld">Nicht öffentlich</span></p>',
    );
    expect(body.html).toContain("Diese Datei ist gerade nicht verfügbar");
    expect(body.html).not.toMatch(new RegExp(`${id(3)}|${id(5)}`));
  });

  it("has addresses without the link on a domain", async () => {
    const site = await getPublicSite(TOKEN, id(1), true);
    const { body } = site!.page!;
    if (body.status !== "ok") throw new Error(body.status);
    const { page, file } = publicAddresses(TOKEN, true);
    expect(body.html).toContain(
      `<a href="${page({ id: id(2), title: "Bruch" })}">Bruch</a>`,
    );
    expect(body.html).toContain(`<a href="${file(id(1), id(4))}">plan.txt</a>`);
    expect(JSON.stringify(site)).not.toContain(TOKEN);
  });

  it("asks for the base of each block by the link, and takes nothing in another form", async () => {
    const block = (base: string, view?: string) => ({
      type: "base",
      attrs: { base, ...(view && { view }) },
    });
    answers["app.read_public_page"] = [
      {
        title: "Hilfe",
        content: JSON.stringify({
          formatVersion: 1,
          type: "doc",
          content: [block(id(6), id(7)), block(id(6)), block("kein-uuid")],
        }),
        files: [],
      },
    ];
    const shown = {
      presentation: "table",
      columns: ["Name"],
      groups: [{ name: null, rows: [[{ text: "Bohrer" }]] }],
      more: false,
    };
    const answer = (content: object) => ({
      ...{ baseId: id(6), viewId: id(7), name: "Lager", table: "Artikel" },
      content: JSON.stringify(content),
    });
    const htmlOf = async () => {
      const { body } = (await getPublicSite(TOKEN, null))!.page!;
      if (body.status !== "ok") throw new Error(body.status);
      return body.html;
    };
    answers["app.read_public_base"] = [answer(shown)];
    const html = await htmlOf();
    expect(asked.at(-1)![1]).toEqual([TOKEN, id(1), 400_000]);
    expect(html).toContain("Bohrer");
    expect(html.match(/Nicht öffentlich/g)).toHaveLength(2);

    // Behind all that a page shows, only that there is more.
    answers["app.read_public_base"] = [{ ...answer(shown), content: null }];
    const last = await htmlOf();
    expect(last).toContain("Lager · Artikel");
    expect(last).toContain("Es gibt weitere Einträge");
    expect(last).not.toContain("Bohrer");

    for (const other of [
      { ...shown, presentation: "chart" },
      { ...shown, entryId: id(8) },
      { ...shown, groups: [{ name: null, rows: [[{ person: "Anna" }]] }] },
    ]) {
      answers["app.read_public_base"] = [answer(other)];
      const hidden = await htmlOf();
      expect(hidden.match(/Nicht öffentlich/g)).toHaveLength(3);
      expect(hidden).not.toMatch(/Lager|Anna|Bohrer/);
    }
  });

  it("is none where the share does not reach, and may be empty", async () => {
    answers["app.read_public_page"] = [];
    expect(await getPublicSite(TOKEN, id(3))).toBeNull();
    answers["app.read_public_page"] = [
      { title: "Neu", content: null, files: [] },
    ];
    expect((await getPublicSite(TOKEN, id(1)))?.page?.body).toEqual({
      status: "ok",
      html: "",
      headings: [],
    });
    answers["app.read_public_tree"] = [{ tree: { name: "Leer", pages: [] } }];
    expect(await getPublicSite(TOKEN, null)).toEqual({
      name: "Leer",
      pages: [],
      page: null,
    });
    answers["app.read_public_tree"] = [{ tree: null }];
    expect(await getPublicSite(TOKEN, null)).toBeNull();
  });

  it("fails without the link when readers take all connections, instead of being none", async () => {
    isExhausted = true;
    for (const read of [
      getPublicSite(TOKEN, id(1)),
      getPublicDownload(TOKEN, id(1), id(4)),
      getPublicSymbol(TOKEN, id(6)),
    ]) {
      const error = await read.catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain(TOKEN);
    }
  });

  it("does not ask the database for what can be no address", async () => {
    for (const token of ["", "short", `${TOKEN}'`, "t".repeat(65)]) {
      expect(await getPublicSite(token, null), token).toBeNull();
      expect(await isPublicSearchable(token, null), token).toBe(false);
    }
    expect(await getPublicSite(TOKEN, "x")).toBeNull();
    expect(await getPublicDownload(TOKEN, id(1), "x")).toBeNull();
    expect(await getPublicSymbol(TOKEN, "x")).toBeNull();
    expect(asked).toEqual([]);
  });
});
