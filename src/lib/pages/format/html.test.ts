// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { withSymbols } from "@/app/_ui/symbol-html";
import { examplePage } from "./example-page";
import { pageToEmbeddedHtml, pageToHtml, type HtmlOptions } from "./html";
import { PAGE_HTML_HEADERS } from "./html-headers";
import { createRandom, randomPage } from "./random-page";
import { PALETTE } from "./types";

// Noted here on purpose, independent of the schema in the module.
const color = (v: string) => (PALETTE as readonly string[]).includes(v);
const side = (v: string) => ["left", "center", "right"].includes(v);
const number = (v: string) => /^\d{1,5}$/.test(v);
const uuid = (v: string) =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const any = () => true;
const word =
  (...words: string[]) =>
  (v: string) =>
    words.includes(v);
const address = (v: string) =>
  /^(https?:\/\/|mailto:|tel:|\/(?!\/))/i.test(v) && !/[\s\\]/.test(v);
const FILE = /^\/api\/v1\/files\/[A-Za-z0-9_-]{1,64}\/content$/;

const BOARD = /^\/api\/v1\/boards\/[A-Za-z0-9_-]{1,64}\/svg(\?v=\d+-\d+)?$/;

type Rules = Record<string, (value: string) => boolean>;
const block = word(
  "unknown",
  "callout",
  "columns",
  "column",
  "image",
  "file",
  "base",
  "app",
  "board",
  "form",
  "button",
  "bookmark",
  "tasks",
);
const styled: Rules = {
  "data-block": block,
  "data-color": color,
  "data-background": color,
  "data-align": side,
};
const anchor = (value: string) => /^block-[a-z][a-z0-9]{11}$/.test(value);
const heading: Rules = { ...styled, id: anchor };
const cell: Rules = { "data-align": side, "data-width": number };
const ALLOWED: Record<string, Rules> = {
  p: {
    ...styled,
    id: anchor,
    "data-part": word("title", "description", "site"),
  },
  br: {},
  strong: {},
  em: {},
  s: {},
  u: {},
  span: {
    "data-block": block,
    "data-kind": word(
      "page",
      "task",
      "project",
      "teamspace",
      "file",
      "mention",
    ),
    "data-status": word(""),
    "data-color": color,
    "data-background": color,
  },
  code: { "data-language": any },
  a: {
    href: address,
    title: any,
    rel: word("noopener noreferrer"),
    target: word("_blank"),
    "data-kind": word("web"),
    "data-part": word("open"),
    "aria-label": (v) => /^(Datei öffnen|Öffnen): /.test(v),
  },
  img: {
    src: (v) => FILE.test(v) || BOARD.test(v),
    alt: any,
    loading: word("lazy"),
    "data-part": word("icon", "image", "preview"),
  },
  ul: { "data-block": block },
  ol: { start: (v) => /^\d{1,9}$/.test(v) },
  li: { "data-checked": word("true", "false") },
  blockquote: {},
  pre: {},
  table: {},
  tbody: {},
  tr: { id: anchor },
  th: cell,
  td: cell,
  hr: {},
  aside: {
    "data-block": block,
    "data-kind": word("note", "tip", "success", "warning", "danger"),
    "data-tone": color,
    "data-emoji": any,
  },
  details: {},
  summary: {},
  div: {
    "data-block": block,
    "data-width": number,
    "data-external": word(""),
    "data-kind": word("page", "task", "project", "teamspace", "file"),
  },
  figure: {
    "data-block": block,
    "data-align": side,
    "data-width": number,
    "data-base": uuid,
    "data-view": uuid,
    "data-app": uuid,
    "data-start": (v) => /^[a-z][a-z0-9]{11}$/.test(v),
    "data-form": uuid,
    "data-field": uuid,
    "data-entry": uuid,
    "data-label": any,
  },
  figcaption: {},
  h1: heading,
  h2: heading,
  h3: heading,
  h4: heading,
  h5: heading,
  h6: heading,
};

function parse(html: string): HTMLElement {
  const root = document.createElement("div");
  // happy-dom, unlike the HTML standard, sees the end of a comment in plain text. Text is all this changes.
  root.innerHTML = html.replace(/--(!?)>/g, "--$1&gt;");
  return root;
}

/** Every element, attribute and comment of the parsed result that is not in the list. */
function violations(root: Node): string[] {
  const found: string[] = [];
  const stack = [...root.childNodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.nodeType === 3) continue;
    if (node.nodeType !== 1) {
      found.push(`node ${node.nodeType}`);
      continue;
    }
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    const rules = Object.hasOwn(ALLOWED, tag) ? ALLOWED[tag] : undefined;
    if (!rules) found.push(tag);
    for (const { name, value } of Array.from(element.attributes)) {
      if (!rules || !Object.hasOwn(rules, name) || !rules[name]!(value)) {
        found.push(`${tag} ${name}=${value}`);
      }
    }
    stack.push(...element.childNodes);
  }
  return found;
}

const squash = (value: string) => value.replace(/[\s\p{Cc}]+/gu, "");

/** Text of the page and the values of the attributes a reader is meant to see. */
function visible(root: HTMLElement): string {
  const attributes = Array.from(root.querySelectorAll("[alt],[title]")).map(
    (e) => `${e.getAttribute("alt")} ${e.getAttribute("title")}`,
  );
  return squash([root.textContent, ...attributes].join(" "));
}

/** Every string a reader should see, found apart from the module. */
function texts(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) for (const child of value) texts(child, found);
  else if (typeof value === "object" && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      const node = value as { type?: string };
      if (key === "text" && node.type === "text") found.push(child as string);
      else if (key === "caption" || key === "alt") found.push(child as string);
      else if (key === "content" || key === "attrs") texts(child, found);
    }
  }
  return found;
}

function render(page: unknown, options?: HtmlOptions) {
  const html = pageToHtml(page, options);
  const root = parse(html);
  expect(violations(root)).toEqual([]);
  return { html, root };
}

const doc = (...content: unknown[]) => ({
  formatVersion: 1,
  type: "doc",
  content,
});
const paragraph = (...content: unknown[]) => ({
  type: "paragraph",
  attrs: { id: "aaaaaaaaaaaa" },
  content,
});
const titles: HtmlOptions["titles"] = (kind, id) => `Titel ${kind} ${id}`;

describe("pageToHtml", () => {
  it("shows every block of the example page", () => {
    const { root } = render(examplePage(), {
      titles,
      href: (kind, id) => `/o/${kind}/${id}`,
    });
    const shown = visible(root);
    for (const value of texts(examplePage())) {
      expect(shown).toContain(squash(value));
    }
    for (const value of ["sparkline", "Morgen", "Seite", "Post"]) {
      expect(shown).toContain(value);
    }
    for (const selector of [
      "h1[id^='block-'][data-color='blue'][data-align='center']",
      "strong",
      "ul ul",
      "ol[start='3']",
      "li[data-checked='true']",
      "li[data-checked='false']",
      "blockquote",
      "pre code[data-language='md']",
      "th[data-width='120']",
      "hr",
      "aside[data-kind='warning']",
      "details > summary",
      "div[data-block='column'][data-width='30']",
      "figure img[loading='lazy'][alt='Bild'][src='/api/v1/files/file-2/content']",
      "a[href='/o/file/file-3']",
      "figure a[href='/o/file/file-2'] img",
      "a[href='/o/base/base-1']",
      "figure[data-block='board'] a[href='/o/board/board-1']",
      "a[href='/o/account/account-1']",
      "a[href='https://example.org/a?b=1'][rel='noopener noreferrer']",
      "div[data-block='unknown']",
    ]) {
      expect(root.querySelector(selector), selector).not.toBeNull();
    }
    expect(root.querySelector("input,button,form")).toBeNull();
  });

  it("loads a file only from an address that checks who asks", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const src = (address: string) => {
      const options = { titles: () => "x", fileUrl: () => address };
      const root = parse(pageToHtml(examplePage(), options));
      return root.querySelector("figure img")?.getAttribute("src");
    };
    for (const address of [
      `/api/v1/shared-pages/${id}/files/${id}/content`,
      `/api/inspections/${id}/files/${id}/content`,
    ]) {
      expect(src(address)).toBe(address);
    }
    for (const address of [
      `/api/inspections/files/${id}/content`,
      `https://example.org/api/inspections/${id}/files/${id}/content`,
    ]) {
      expect(src(address), address).toBeFalsy();
    }
  });

  it("shows a board with its place and its picture, which only comes from this instance", () => {
    const page = doc({
      type: "board",
      attrs: { id: "aaaaaaaaaaaa", board: "board-1" },
    });
    const shown = (picture: string) =>
      render(page, {
        titles,
        places: () => "Relaunch",
        href: () => "/w/boards/board-1",
        pictures: () => picture,
      }).root;
    const picture = "/api/v1/boards/board-1/svg?v=4-1";
    const card = shown(picture).querySelector("figure")!;
    expect(card.textContent).toBe("Titel board board-1RelaunchÖffnen");
    const image = card.querySelector("img")!;
    expect(image.getAttribute("src")).toBe(picture);
    expect(image.getAttribute("loading")).toBe("lazy");
    expect(image.getAttribute("alt")).toBe("Vorschau von Titel board board-1");
    for (const address of [
      "https://example.org/a.svg",
      `https://example.org${picture}`,
      "data:image/svg+xml,<svg/>",
    ]) {
      const src = shown(address).querySelector("img")!.getAttribute("src");
      expect(src, address).toBeFalsy();
    }
    // Without its name nothing else is told either.
    const hidden = (title: null | undefined) =>
      render(page, {
        titles: () => title,
        places: () => "Relaunch",
        href: () => "/w/boards/board-1",
        pictures: () => picture,
      }).html;
    expect(hidden(undefined)).toBe(
      '<figure data-block="board"><p data-part="title">Board: Keine Berechtigung</p></figure>',
    );
    expect(hidden(null)).toContain("Board: Gelöscht");
    expect(hidden(null)).not.toContain("board-1");
  });

  it("tells nothing about targets without a title", () => {
    const { html, root } = render(examplePage(), {
      href: (kind, id) => `/o/${kind}/${id}`,
    });
    expect(root.querySelector("img")).toBeNull();
    for (const id of [
      "page-1",
      "task-1",
      "file-",
      "base-1",
      "board-1",
      "account-1",
      "page-2",
    ]) {
      expect(html).not.toContain(id);
    }
    expect(root.textContent).toContain("Keine Berechtigung");
    expect(root.textContent).toContain("Unterschrift");
    expect(root.textContent).toContain("Bild");
  });

  it("checks the addresses of the callback", () => {
    const { root } = render(examplePage(), {
      titles,
      href: () => "javascript:alert(1)",
    });
    expect(root.querySelector("a[href^='/api']")).not.toBeNull();
  });

  const SCRIPT = "<script>alert(1)</script>";
  const BAD = [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "java\nscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:x",
    "//evil.example.org/a.png",
    "/\\evil.example.org",
    " https://evil.example.org",
    `https://example.org/"><script>`,
  ];

  it.each(BAD)("drops the address %j", (href) => {
    const attrs = { href, title: SCRIPT, onerror: "x", style: "x" };
    const { root } = render(
      doc(
        paragraph(
          { type: "text", text: "a", marks: [{ type: "link", attrs }] },
          { type: "weblink", attrs },
          { type: "reference", attrs: { kind: "page", target: href } },
          { type: "mention", attrs: { account: href } },
        ),
        { type: "bookmark", attrs },
        { type: "image", attrs: { file: href, alt: SCRIPT, src: href } },
        { type: "file", attrs: { file: href } },
        { type: "base", attrs: { base: href } },
      ),
      { titles },
    );
    if (!href.startsWith("https://example.org/")) {
      expect(root.querySelector("a,img")).toBeNull();
    }
    expect(root.textContent).toContain(SCRIPT);
  });

  it("names a base and its view for a page that shows its entries, but only to who sees it", () => {
    const [base, view] = [1, 2].map(
      (n) => `00000000-0000-4000-8000-00000000000${n}`,
    );
    const page = doc({ type: "base", attrs: { base, view } });
    const titles = () => "Lager";
    const block = render(page, { titles, live: true }).root.querySelector(
      "figure[data-block=base]",
    )!;
    expect(block.textContent).toBe("Base: Lager");
    expect(block.getAttribute("data-base")).toBe(base);
    expect(block.getAttribute("data-view")).toBe(view);
    for (const options of [
      { titles },
      { live: true },
      { live: true, titles: () => null },
    ]) {
      const { html } = render(page, options);
      expect(html).not.toContain(base);
      expect(html).not.toContain(view);
    }
  });

  it("names what a form and a button need, but only to who sees the base", () => {
    const [base, form, field, entry] = [1, 2, 3, 4].map(
      (n) => `00000000-0000-4000-8000-00000000000${n}`,
    );
    const label = "Inventur anstoßen";
    const page = doc(
      { type: "form", attrs: { base, form } },
      { type: "button", attrs: { base, field, entry, label } },
    );
    const titles = () => "Lager";
    const { root } = render(page, { titles, live: true });
    const [first, second] = root.querySelectorAll<HTMLElement>("figure");
    expect(first!.textContent).toBe("Formular: Lager");
    expect({ ...first!.dataset }).toEqual({ block: "form", base, form });
    expect(second!.textContent).toBe(`Knopf „${label}“: Lager`);
    expect({ ...second!.dataset }).toEqual({
      ...{ block: "button", base, field, entry, label },
    });
    expect(render(page, { titles }).root.textContent).toBe(
      `Formular: LagerKnopf „${label}“: Lager`,
    );
    for (const options of [
      { titles },
      { live: true },
      { live: true, titles: () => null },
    ]) {
      const { html } = render(page, options);
      for (const id of [base, form, field, entry]) {
        expect(html).not.toContain(id);
      }
    }
    expect(render(page, { live: true }).root.textContent).toBe(
      "Formular: Keine BerechtigungKnopf: Keine Berechtigung",
    );
  });

  it("names an app only for a page that shows it, and its page only to whoever gets that", () => {
    const app = "0197c0de-0000-7000-8000-000000000003";
    const start = "startseite01";
    const page = doc({ type: "app", attrs: { app, start } });
    const options = { titles: () => "Lager", live: true };
    const shown = (pages?: string[]) =>
      render(page, { ...options, appPages: () => pages }).root.querySelector(
        "figure[data-block=app]",
      )!;
    expect(shown([start]).textContent).toBe("App: Lager");
    expect(shown([start]).getAttribute("data-app")).toBe(app);
    expect(shown([start]).getAttribute("data-start")).toBe(start);
    for (const pages of [undefined, [], ["startseite02"]]) {
      expect(shown(pages).outerHTML).not.toContain(start);
    }
    for (const how of [
      { ...options, live: false },
      { live: true },
      { live: true, titles: () => null },
    ]) {
      const { html } = render(page, { ...how, appPages: () => [start] });
      expect(html).not.toContain(app);
      expect(html).not.toContain(start);
    }
    expect(render(page).root.textContent).toBe("App: Keine Berechtigung");
    expect(render(page, { titles: () => null }).root.textContent).toBe(
      "App: Gelöscht",
    );
  });

  it("drops what an attribute could smuggle in", () => {
    const hostile = `"><img src=x onerror=alert(1)>`;
    const attrs = JSON.parse(
      `{"__proto__":{"onclick":"x"},"constructor":"x","onerror":"x","style":"color:red","class":"x"}`,
    ) as Record<string, unknown>;
    for (const name of [
      "id",
      "color",
      "background",
      "align",
      "level",
      "start",
      "language",
      "kind",
      "icon",
      "width",
      "file",
      "alt",
      "caption",
      "colwidth",
      "checked",
      "title",
      "href",
      "base",
      "form",
      "field",
      "entry",
      "label",
    ]) {
      attrs[name] = hostile;
    }
    const types = [
      "paragraph",
      "heading",
      "bulletList",
      "orderedList",
      "listItem",
      "taskList",
      "taskItem",
      "blockquote",
      "codeBlock",
      "table",
      "tableRow",
      "tableCell",
      "tableHeader",
      "horizontalRule",
      "callout",
      "details",
      "detailsSummary",
      "detailsContent",
      "columns",
      "column",
      "image",
      "file",
      "base",
      "form",
      "button",
      "bookmark",
      "reference",
      "weblink",
      "mention",
      "hardBreak",
      "text",
      "__proto__",
      "constructor",
      "script",
      "<script>",
    ];
    const nodes = types.map((type) => ({
      type,
      attrs,
      text: SCRIPT,
      marks: [
        { type: "color", attrs },
        { type: "link", attrs },
        { type: "__proto__" },
      ],
      content: [{ type, attrs, text: "innen" }],
    }));
    for (const content of [nodes, [paragraph(...nodes)]]) {
      const { root } = render(doc(...content), { titles });
      expect(root.textContent).toContain(SCRIPT);
      expect(root.textContent).toContain("innen");
    }
  });

  it("shows unknown blocks with HTML in their text as text", () => {
    const { root } = render(
      doc({
        type: "iframe",
        attrs: { src: "https://evil.example.org" },
        content: [{ type: "text", text: "<iframe src=x></iframe>" }],
      }),
    );
    expect(root.textContent).toContain("iframe: <iframe src=x></iframe>");
  });

  it("takes anything at all", () => {
    for (const page of [null, 1, "x", [], {}, { content: 1 }]) {
      expect(() => render(page)).not.toThrow();
    }
    const { root } = render(
      doc(
        null,
        1,
        true,
        "lose",
        { content: "tief" },
        {
          type: "paragraph",
          content: "Zeichenkette",
        },
        {
          type: "table",
          content: ["zelle", { type: "tableRow", content: {} }],
        },
        {
          type: "horizontalRule",
          content: [
            paragraph({ type: "text", text: "unter\u0000strich\ud800" }),
          ],
        },
        {
          type: "heading",
          attrs: { level: 9 },
          content: [{ type: "text", text: "Kopf" }],
        },
      ),
    );
    for (const value of [
      "lose",
      "tief",
      "Zeichenkette",
      "zelle",
      "strich",
      "Kopf",
    ]) {
      expect(root.textContent).toContain(value);
    }
  });

  it("gives each anchor once", () => {
    const head = { type: "heading", attrs: { id: "aaaaaaaaaaaa", level: 2 } };
    const { root } = render(doc(head, head));
    expect(root.querySelectorAll("[id='block-aaaaaaaaaaaa']")).toHaveLength(1);
  });

  it.each([
    "blockquote",
    "listItem",
    "bulletList",
    "column",
    "tableRow",
    "paragraph",
    "unknown",
  ])("stands deeply nested %s", (type) => {
    let node: unknown = { type: "text", text: "Boden" };
    for (let i = 0; i < 100_000; i++) node = { type, content: [node] };
    expect(render(doc(node)).root.textContent).toContain("Boden");
  });

  it("stands long lists", () => {
    const many = Array.from({ length: 200_000 }, () => ({
      type: "text",
      text: "a",
    }));
    expect(
      pageToHtml(doc({ type: "paragraph", content: many })).length,
    ).toBeGreaterThan(200_000);
    expect(pageToHtml(doc({ type: "x", content: many }))).toContain("aaa");
  });

  it("shows every text of random pages", () => {
    for (let seed = 0; seed < 300; seed++) {
      const page = randomPage(createRandom(seed));
      const { root } = render(page, { titles });
      const shown = visible(root);
      for (const value of texts(page)) {
        expect(shown, `seed ${seed}`).toContain(squash(value));
      }
    }
  });

  it("stands random pages with hostile values", () => {
    const VALUES: unknown[] = [
      null,
      7,
      -1,
      1e21,
      true,
      "",
      SCRIPT,
      `" onload="x`,
      "javascript:x",
      [],
      [SCRIPT],
      {},
      { type: "script" },
      "</p><script>",
    ];
    for (let seed = 0; seed < 300; seed++) {
      const random = createRandom(seed);
      const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)]!;
      const page = randomPage(random);
      const stack: unknown[] = [page];
      while (stack.length > 0) {
        const value = stack.pop();
        if (typeof value !== "object" || value === null) continue;
        const object = value as Record<string, unknown>;
        for (const key of Object.keys(object)) {
          if (random() < 0.15) object[key] = pick(VALUES);
          else stack.push(object[key]);
        }
        if (random() < 0.05)
          object[pick(["onerror", "style", "text", "attrs", "marks"])] =
            pick(VALUES);
      }
      expect(() => render(page, { titles }), `seed ${seed}`).not.toThrow();
    }
  });
});

describe("pageToEmbeddedHtml", () => {
  const heading = (level: number, id: string, value: string) => ({
    type: "heading",
    attrs: { id, level },
    content: [{ type: "text", text: value }],
  });

  it("puts the headings below the title and names them for jumping", () => {
    const { html, headings } = pageToEmbeddedHtml(
      doc(
        heading(1, "aaaaaaaaaaaa", "Eins <b>"),
        {
          type: "blockquote",
          content: [heading(5, "bbbbbbbbbbbb", "Fünf")],
        },
        heading(2, "aaaaaaaaaaaa", "Doppelte ID"),
      ),
    );
    const root = parse(html);
    expect(root.querySelector("h3#block-aaaaaaaaaaaa")).not.toBeNull();
    expect(root.querySelector("h6#block-bbbbbbbbbbbb")).not.toBeNull();
    expect(root.querySelector("h1,h2,b")).toBeNull();
    expect(headings).toEqual([
      { id: "block-aaaaaaaaaaaa", level: 1, text: "Eins <b>" },
      { id: "block-bbbbbbbbbbbb", level: 5, text: "Fünf" },
    ]);
  });

  it("names what holds a mention, and nothing twice", () => {
    const mention = { type: "mention", attrs: { account: "k-1" } };
    const paragraph = (id: string, ...content: object[]) => ({
      type: "paragraph",
      attrs: { id },
      content,
    });
    const page = doc(
      paragraph("aaaaaaaaaaaa", { type: "text", text: "ohne" }),
      paragraph("bbbbbbbbbbbb", mention),
      paragraph("bbbbbbbbbbbb", mention),
      {
        type: "table",
        attrs: { id: "cccccccccccc" },
        content: [
          {
            type: "tableRow",
            attrs: { id: "dddddddddddd" },
            content: [{ type: "tableCell", content: [mention] }],
          },
        ],
      },
    );
    const { html, headings } = pageToEmbeddedHtml(page);
    const ids = [...parse(html).querySelectorAll("[id]")];
    expect(ids.map((it) => `${it.localName} ${it.id}`)).toEqual([
      "p block-bbbbbbbbbbbb",
      "tr block-dddddddddddd",
    ]);
    expect(headings).toEqual([]);
    const changes = new Map();
    expect(pageToHtml(page, { changes })).not.toContain("id=");
  });

  it("lets tables and code be scrolled with the keyboard", () => {
    const root = parse(pageToEmbeddedHtml(examplePage(), { titles }).html);
    expect(
      root.querySelector("div[data-block='table'][tabindex='0'] > table"),
    ).not.toBeNull();
    expect(root.querySelector("pre[tabindex='0']")).not.toBeNull();
  });
});

describe("PAGE_HTML_HEADERS", () => {
  it("sandboxes without scripts and forbids guessing", () => {
    const policy = PAGE_HTML_HEADERS["Content-Security-Policy"];
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("sandbox");
    expect(policy).not.toMatch(/allow-scripts|unsafe/);
    expect(PAGE_HTML_HEADERS["X-Content-Type-Options"]).toBe("nosniff");
  });
});

describe("scan notes", () => {
  const page = (file: string) => ({
    type: "doc",
    content: [
      { type: "image", attrs: { id: "aaaaaaaaaaaa", file, width: 50 } },
      { type: "file", attrs: { id: "bbbbbbbbbbbb", file } },
    ],
  });
  const html = (state: "blocked" | "unscanned", title?: string) =>
    pageToHtml(page("f1"), { titles: () => title, scans: () => state });

  it("marks what is unchecked or blocked, and shows no blocked image", () => {
    expect(html("unscanned", "a.png").match(/Ungeprüft\./g)).toHaveLength(2);
    expect(html("unscanned", "a.png")).toContain("<img");
    expect(html("blocked", "a.png").match(/Gesperrt:/g)).toHaveLength(2);
    expect(html("blocked", "a.png")).not.toContain("<img");
  });

  it("says nothing about a file the reader does not see", () => {
    expect(html("blocked")).not.toContain("Gesperrt");
  });
});

describe("a target that is deleted for good", () => {
  it("says so without a link or an image", () => {
    const { root } = render(examplePage(), {
      titles: () => null,
      href: (kind, id) => `/o/${kind}/${id}`,
    });
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector('a[href^="/o/"]')).toBeNull();
    expect(root.textContent).toContain("Gelöscht");
    expect(root.textContent).not.toContain("Keine Berechtigung");
  });
});

describe("the symbol of what a page points to", () => {
  const id = "0f0e0d0c-0000-4000-8000-000000000001";
  const chip = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "reference",
            attrs: { kind: "project", target: id, label: "x" },
          },
        ],
      },
    ],
  };
  const show = (options: HtmlOptions) => pageToHtml(chip as never, options);

  it("stands on a chip in place of the sign of its kind", () => {
    const html = show({
      titles: () => "Weinhandel",
      symbols: () => ({ icon: "wine", color: "#4a7fe0", imageId: null }),
    });
    expect(html).toContain('data-symbol=""');
    expect(html).toContain('<use href="#symbol-wine">');
    expect(html).toContain('data-color="#4a7fe0"');
    expect(html).not.toContain("style=");
    expect(withSymbols(html)).toMatch(
      /^<p><span[^>]*><svg data-part="symbol" [^>]*style="color: light-dark\(#[0-9a-f]{6}, #[0-9a-f]{6}\)"[^>]*><use href="[^"]*#wine">/,
    );
    expect(
      show({
        titles: () => "Weinhandel",
        symbols: () => ({ icon: "wine", color: null, imageId: id }),
      }),
    ).toContain(`src="/api/symbol-images/${id}"`);
  });

  it("is not told where the title is not, and nothing else gets in", () => {
    const symbols = () => ({ icon: "wine", color: null, imageId: id });
    for (const titles of [() => null, () => undefined, undefined])
      expect(show({ titles, symbols })).not.toContain("symbol");
    const html = show({
      titles: () => "x",
      symbols: () => ({ icon: '"><b>', color: null, imageId: null }),
    });
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("href=");
  });
});

it("shows a callout in the colour of its kind unless it has its own", () => {
  const callout = (attrs: object) =>
    pageToHtml({
      type: "doc",
      content: [{ type: "callout", attrs, content: [] }],
    });
  expect(callout({ kind: "success" })).toContain('data-tone="green"');
  expect(callout({ kind: "danger", color: "blue" })).toContain(
    'data-tone="blue"',
  );
  expect(callout({ kind: "tip" })).not.toContain("data-tone");
});
