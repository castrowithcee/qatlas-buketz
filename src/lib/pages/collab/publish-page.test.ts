import { describe, expect, it } from "vitest";
import {
  publicAddresses,
  publicFilePath,
  publicSharePath,
} from "@/lib/auth/routes";
import { examplePage } from "../format/example-page";
import { createRandom, randomPage } from "../format/random-page";
import { NODES } from "../format/schema";
import type { Page } from "../format/types";
import { renderPage, type RenderInput } from "./output";
import { publishPage } from "./publish-page";

const INSTANCE = "https://qatlas-one.example";
const TOKEN = "t".repeat(32);
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [PAGE, SHOWN, HIDDEN, FILE, WAITING] = [1, 2, 3, 4, 5].map(uuid) as [
  string,
  string,
  string,
  string,
  string,
];
const SECRET = "Geheim";

const node = (type: string, attrs?: object, content?: object[]) => ({
  type,
  ...(attrs && { attrs }),
  ...(content && { content }),
});
const text = (value: string, href?: string) => ({
  type: "text",
  text: value,
  ...(href && { marks: [{ type: "link", attrs: { href } }] }),
});
const doc = (...content: object[]) =>
  ({ formatVersion: 1, type: "doc", content }) as unknown as Page;

const titles: RenderInput["titles"] = [
  {
    kind: "page",
    id: SHOWN,
    title: "Preise",
    href: publicSharePath(TOKEN, SHOWN),
  },
  {
    kind: "file",
    id: FILE,
    title: "plan.png",
    content: publicFilePath(TOKEN, PAGE, FILE),
  },
];
const publication = { instance: INSTANCE, notReleased: [WAITING] };

const htmlOf = (...content: object[]) => htmlWith(titles, ...content);
function htmlWith(titles: RenderInput["titles"], ...content: object[]): string {
  const result = renderPage({
    page: new TextEncoder().encode(JSON.stringify(doc(...content))),
    as: "html",
    embedded: true,
    titles,
    publishedFor: publication,
  });
  if (!result.ok) throw new Error(result.error.code);
  return new TextDecoder().decode(result.text);
}
const withheld = (note: string) => `<span data-block="withheld">${note}</span>`;
const NOTE = `<p>${withheld("Nicht öffentlich")}</p>`;
const p = (...content: object[]) => node("paragraph", undefined, content);

describe("a public page", () => {
  it("hides a kind of node that nobody has assigned yet", () => {
    NODES.set("poster", { group: "block", id: true, content: "blocks" });
    try {
      const page = publishPage(
        doc(node("poster", { board: HIDDEN }, [p(text(SECRET))])),
        [],
        publication,
      );
      expect(JSON.stringify(page)).not.toMatch(
        new RegExp(`${SECRET}|${HIDDEN}|poster`),
      );
      expect(JSON.stringify(page)).toContain("Nicht öffentlich");
    } finally {
      NODES.delete("poster");
    }
  });

  it("hides a board, even one whose name somebody passed on by mistake", () => {
    const board = node("board", { id: "block0000001", board: SHOWN });
    const page = publishPage(
      doc(board),
      [{ kind: "board", id: SHOWN }],
      publication,
    );
    expect(JSON.stringify(page)).not.toMatch(new RegExp(`${SHOWN}|board`));
    expect(htmlOf(board)).toBe(NOTE);
  });

  it.each<[string, object]>([
    ["image", { file: HIDDEN, alt: SECRET, caption: SECRET, width: 50 }],
    ["file", { file: HIDDEN, title: SECRET }],
    ["base", { base: HIDDEN, view: HIDDEN }],
    // Seen by nobody without an account, even if somebody passed it on by mistake.
    ["base", { base: SHOWN }],
    ["form", { base: SHOWN, form: HIDDEN }],
    ["button", { base: SHOWN, field: HIDDEN, entry: HIDDEN, label: SECRET }],
    ["app", { app: HIDDEN, start: SECRET }],
    // Also one whose name somebody passed on by mistake.
    ["app", { app: SHOWN }],
    ["bookmark", { kind: "page", target: HIDDEN, title: SECRET }],
    ["bookmark", { kind: "task", target: SHOWN }],
    ["bookmark", { target: HIDDEN }],
    ["bookmark", { href: `${INSTANCE}/konto`, title: SECRET }],
    ["bookmark", { href: `/workspaces/${HIDDEN}`, title: SECRET }],
    ["board", { id: "block0000001", board: HIDDEN, title: SECRET }],
    ["reference", { kind: "page", target: HIDDEN }],
  ])("says of a hidden %s nothing but that", (type, attrs) => {
    expect(htmlOf(node(type, attrs, [p(text(SECRET))]))).toBe(NOTE);
  });

  it.each<[string, object]>([
    ["mention", { account: HIDDEN, name: SECRET }],
    ["reference", { kind: "page", target: HIDDEN, title: SECRET }],
    ["reference", { kind: "task", target: HIDDEN }],
    ["reference", { kind: "project", target: SHOWN }],
    ["reference", {}],
    ["weblink", { href: `${INSTANCE}/suche`, title: SECRET }],
    ["weblink", { href: `https://alt.example/workspaces/${HIDDEN}` }],
    ["sticker", { owner: HIDDEN }],
  ])("says no more of a hidden %s within text", (type, attrs) => {
    const html = htmlOf(p(text("Siehe "), node(type, attrs), text(".")));
    expect(html).toBe(`<p>Siehe ${withheld("Nicht öffentlich")}.</p>`);
  });

  it("keeps out what stands in cells, titles, code and columns", () => {
    const hidden = node("mention", { account: HIDDEN });
    const html = htmlOf(
      node("table", undefined, [
        node("tableRow", undefined, [
          node("tableCell", undefined, [hidden]),
          node("ribbon", { target: HIDDEN }, [text(SECRET)]),
        ]),
      ]),
      node("details", undefined, [
        node("detailsSummary", undefined, [node("glow", {}, [text(SECRET)])]),
        node("detailsContent", undefined, [node("base", { base: HIDDEN })]),
      ]),
      node("codeBlock", undefined, [node("glow", {}, [text(SECRET)])]),
      node("columns", undefined, [
        node("column", undefined, [
          p(text(SECRET, `${INSTANCE}/konto`), text(" "), text(SECRET, "/x")),
        ]),
        node("column", undefined, [node("file", { file: HIDDEN })]),
      ]),
      node("heading", { id: "block0000009", level: 1 }, [hidden]),
    );
    expect(html).not.toMatch(new RegExp(`${HIDDEN}|${SECRET}|data-kind`));
    expect(html.match(/Nicht öffentlich/g)).toHaveLength(9);
  });

  it("shows an image under its address on a domain", () => {
    const content = publicAddresses("", true).file(PAGE, FILE);
    expect(
      htmlWith(
        [{ kind: "file", id: FILE, title: "plan.png", content }],
        node("image", { file: FILE, alt: "Plan" }),
      ),
    ).toContain(`<img src="${content}" alt="Plan"`);
  });

  it("shows what is public with it under public addresses", () => {
    const file = publicFilePath(TOKEN, PAGE, FILE);
    const html = htmlOf(
      p(
        node("reference", { kind: "page", target: SHOWN }),
        node("weblink", { href: "https://example.org/", title: "Fremd" }),
        text("dort", "https://example.org/x"),
      ),
      node("image", { file: FILE, alt: "Plan", caption: "Bild 1" }),
      node("file", { file: FILE }),
      node("bookmark", { kind: "page", target: SHOWN }),
      node("bookmark", { href: "https://example.org/y", title: "Karte" }),
    );
    expect(html).toContain(
      `<a href="${publicSharePath(TOKEN, SHOWN)}">Preise</a>`,
    );
    expect(html).toContain(`<img src="${file}" alt="Plan"`);
    expect(html).toContain("Bild 1");
    expect(html).toContain(`<a href="${file}">plan.png</a>`);
    for (const address of ["", "x", "y"]) {
      expect(html).toContain(`href="https://example.org/${address}"`);
    }
    expect(html).not.toMatch(/\/api\/|Nicht öffentlich|Keine Berechtigung/);
  });

  it("drops a stored note, which only it may set", () => {
    const stored = { ...text("Offen"), marks: [{ type: "withheld" }] };
    expect(htmlOf(p(stored))).toBe("<p>Offen</p>");
  });

  it("does not name a file that is not released", () => {
    const attrs = { file: WAITING, alt: SECRET, caption: SECRET };
    expect(htmlOf(node("image", attrs), node("file", attrs))).toBe(
      `<p>${withheld("Diese Datei ist gerade nicht verfügbar")}</p>`.repeat(2),
    );
  });

  it("holds no target, whatever it held", () => {
    const pages = [examplePage()];
    const random = createRandom(206);
    for (let n = 0; n < 200; n++) pages.push(randomPage(random));
    for (const page of pages) {
      const held = JSON.stringify(page).match(
        /"(?:target|file|base|account)":"[^"]+"/g,
      );
      const published = JSON.stringify(publishPage(page, [], publication));
      for (const target of held ?? []) expect(published).not.toContain(target);
      expect(published).not.toContain("Keine Berechtigung");
    }
  });

  describe("with bases", () => {
    const VIEW = uuid(7);
    const bases = [
      {
        ...{ baseId: SHOWN, viewId: VIEW, name: "Lager <i>", table: "Artikel" },
        content: {
          presentation: "table" as const,
          columns: ["Name", "Seite", "Status"],
          groups: [
            {
              name: null,
              rows: [
                [
                  { text: "<script>x</script><!-- y" },
                  {
                    text: "https://example.org/",
                    href: "https://example.org/",
                  },
                  { options: [{ name: "Offen", color: "teal" as const }] },
                ],
                [
                  { text: "Zwei" },
                  {
                    text: `${INSTANCE}/workspaces/${HIDDEN}`,
                    href: `${INSTANCE}/workspaces/${HIDDEN}`,
                  },
                  null,
                ],
                [
                  { text: "Drei" },
                  { text: SECRET, href: "javascript:alert(1)" },
                  null,
                ],
              ],
            },
          ],
          more: true,
        },
      },
    ];
    const html = (content: object[], shown: typeof bases = bases) => {
      const result = renderPage({
        page: new TextEncoder().encode(JSON.stringify(doc(...content))),
        as: "html",
        embedded: true,
        titles,
        publishedFor: { ...publication, bases: shown },
      });
      if (!result.ok) throw new Error(result.error.code);
      return new TextDecoder().decode(result.text);
    };
    const block = (attrs: object) => node("base", attrs, [p(text(SECRET))]);

    it("shows exactly the confirmed block, as text", () => {
      const shown = html([block({ base: SHOWN, view: VIEW.toUpperCase() })]);
      expect(shown).toContain("Lager &#x3C;i> · Artikel");
      expect(shown).toContain('<th scope="col">Name</th>');
      expect(shown).toContain("&#x3C;script>x&#x3C;/script>&#x3C;!-- y");
      expect(shown).toContain(
        '<a href="https://example.org/" rel="noopener noreferrer">https://example.org/</a>',
      );
      expect(shown).toContain('<span data-option="teal">Offen</span>');
      expect(shown).toContain(`<td>${withheld("Nicht öffentlich")}</td>`);
      expect(shown).toContain(`<td>${SECRET}</td>`);
      expect(shown).toContain("Es gibt weitere Einträge");
      expect(shown).not.toMatch(
        new RegExp(`<script|<!--|javascript|${HIDDEN}|${SHOWN}|${VIEW}`),
      );
    });

    it.each([
      ["another view", { base: SHOWN, view: HIDDEN }],
      ["no view", { base: SHOWN }],
      ["another base", { base: HIDDEN, view: VIEW }],
      ["a view that is none", { base: SHOWN, view: "x" }],
    ])("hides a block with %s like everything else", (_, attrs) => {
      expect(html([block(attrs)])).toBe(NOTE);
      expect(html([node("base", { ...attrs, title: SECRET })])).toBe(NOTE);
    });

    it("hides an address of the instance in a heading like in a cell", () => {
      const [base] = bases;
      const at = (href: string) => ({ name: href, href, rows: [[null]] });
      const shown = html([block({ base: SHOWN, view: VIEW })], [
        {
          ...base!,
          content: {
            ...base!.content,
            columns: ["Name"],
            groups: [
              at(`${INSTANCE}/workspaces/${HIDDEN}`),
              at("https://example.org/a"),
            ],
          },
        },
      ] as unknown as typeof bases);
      expect(shown).toContain(
        `<p data-part="group">${withheld("Nicht öffentlich")}</p>`,
      );
      expect(shown).toContain('<p data-part="group">https://example.org/a</p>');
      expect(shown).not.toContain(HIDDEN);
    });

    it("shows of hundreds of blocks together no more than fits", () => {
      const [base] = bases;
      const row = Array.from({ length: 20 }, () => ({ text: "1" }));
      const content = {
        presentation: "table" as const,
        columns: row.map((_, at) => `S${at}`),
        groups: [{ name: null, rows: Array.from({ length: 400 }, () => row) }],
        more: false,
      };
      // Also the same one again and again.
      const shown = html(
        Array.from({ length: 500 }, () => block({ base: SHOWN, view: VIEW })),
        [{ ...base!, content }] as unknown as typeof bases,
      );
      const cells = shown.match(/<t[dh]/g)!.length;
      expect(cells).toBeGreaterThan(10_000);
      expect(cells).toBeLessThanOrEqual(20_000);
      expect(shown.match(/data-part="title"/g)).toHaveLength(500);
      expect(shown.match(/data-part="more"/g)!.length).toBeGreaterThan(490);
      expect(shown.length).toBeLessThan(1_000_000);
    });

    it("hides every base without a confirmation, also by another node", () => {
      expect(html([block({ base: SHOWN, view: VIEW })], [])).toBe(NOTE);
      expect(
        html([p(node("reference", { kind: "base", target: SHOWN }))]),
      ).not.toMatch(new RegExp(`Lager|${SHOWN}`));
    });
  });
});
