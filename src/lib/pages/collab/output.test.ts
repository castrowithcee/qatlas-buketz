import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { canonical } from "../format/canonical";
import { examplePage } from "../format/example-page";
import { createRandom, randomPage } from "../format/random-page";
import { FORMAT_VERSION, type UnknownNode } from "../format/types";
import { checkPage } from "../format/validate";
import { pageToMarkdown } from "../format/write";
import { mergeWrite } from "./merge";
import {
  openPage,
  renderPage,
  type RenderInput,
  type StoredPage,
} from "./output";
import type { Source } from "./source";
import { createTypes, FRAGMENT } from "./state";
import {
  after,
  merged,
  nodesIn,
  pageOf,
  store,
  textOf,
  write,
} from "./test-page";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function open(source: Source | StoredPage) {
  const result = openPage(source);
  if (!result.ok) throw new Error(result.error.code);
  const page = JSON.parse(decode(result.page));
  const render = (
    as: RenderInput["as"],
    titles: RenderInput["titles"] = [],
  ) => {
    const output = renderPage({ page: result.page, as, titles });
    if (!output.ok) throw new Error(output.error.code);
    return decode(output.text);
  };
  return { ...result, page, render };
}

describe("reading a page", () => {
  it("gives JSON, Markdown and HTML", () => {
    const page = canonical(examplePage());
    const result = open(store(page.content));
    expect(result.page).toEqual(page);
    expect(result.render("markdown")).toBe(pageToMarkdown(page));
    expect(result.render("html")).toContain("<h1");
  });

  it("reads the JSON of a version like the page it was made of", () => {
    const { page, targets, render } = open(store(examplePage().content));
    const version = open({ json: JSON.stringify(page) });
    expect(version).toMatchObject({ page, targets });
    expect(version.render("markdown")).toBe(render("markdown"));
  });

  it("lists what the page points to and shows only titles it is given", () => {
    const reference = {
      type: "reference",
      attrs: { kind: "task", target: "t-1" },
    };
    const { targets, render } = open(
      store([
        {
          type: "paragraph",
          attrs: { id: "aaaaaaaaaaaa" },
          content: [
            reference,
            reference,
            { type: "mention", attrs: { account: "k-1" } },
          ],
        },
        {
          type: "callout",
          attrs: { id: "bbbbbbbbbbbb", kind: "note" },
          content: [
            {
              type: "image",
              attrs: { id: "cccccccccccc", file: "f-1", alt: "Bild" },
            },
            {
              type: "bookmark",
              attrs: { id: "dddddddddddd", kind: "page", target: "p-1" },
            },
            {
              type: "base",
              attrs: { id: "eeeeeeeeeeee", base: "d-1", view: "v-1" },
            },
          ],
        },
        {
          type: "poll",
          attrs: { id: "ffffffffffff", kind: "page", target: "hidden" },
        },
      ]),
    );
    expect(targets).toEqual([
      { kind: "task", id: "t-1" },
      { kind: "account", id: "k-1" },
      { kind: "file", id: "f-1" },
      { kind: "page", id: "p-1" },
      { kind: "base", id: "d-1" },
    ]);
    const titles = [
      { kind: "task" as const, id: "t-1", title: "Angebot", href: "/t/1" },
    ];
    expect(render("markdown", titles)).toContain(":ref[Angebot]");
    expect(render("markdown", titles)).toContain("Keine Berechtigung");
    expect(render("html", titles)).toContain('<a href="/t/1">Angebot</a>');
  });

  it("links short ids only in HTML for the interface and never on a public page", () => {
    const { page, shortIds, targets, ...rest } = openPage(
      store([
        { type: "paragraph", content: [{ type: "text", text: "Zu WEB-12" }] },
      ]),
    ) as Extract<ReturnType<typeof openPage>, { ok: true }>;
    expect(rest.ok).toBe(true);
    expect(targets).toEqual([]);
    expect(shortIds).toEqual([{ kind: "short_id", id: "WEB-12" }]);
    const show = (more: Partial<RenderInput>) => {
      const output = renderPage({
        page,
        as: "html",
        titles: [
          { kind: "short_id", id: "WEB-12", title: "Bauen", href: "/t/1" },
        ],
        ...more,
      });
      if (!output.ok) throw new Error(output.error.code);
      return decode(output.text);
    };
    expect(show({ embedded: true })).toBe(
      '<p>Zu <a href="/t/1" data-kind="task" data-tip="Bauen" aria-description="Bauen">WEB-12</a></p>',
    );
    expect(show({ embedded: true, titles: [] })).toBe("<p>Zu WEB-12</p>");
    expect(show({})).toBe("<p>Zu WEB-12</p>");
    expect(show({ as: "markdown" })).toBe("Zu WEB-12\n");
    const publishedFor = {
      instance: "https://qatlas-one.example",
      notReleased: [],
      bases: [],
    };
    expect(show({ embedded: true, publishedFor })).toBe("<p>Zu WEB-12</p>");
  });

  it("shows a page that is not valid in HTML, but not in Markdown", () => {
    const { ok, page } = openPage(
      store([{ type: "heading", attrs: { id: "aaaaaaaaaaaa" } }]),
    ) as { ok: true; page: Uint8Array };
    expect(ok).toBe(true);
    expect(renderPage({ page, as: "html", titles: [] }).ok).toBe(true);
    expect(renderPage({ page, as: "markdown", titles: [] })).toMatchObject({
      error: { code: "invalid_page" },
    });
  });

  it("gives a repeated block ID the same new one every time", () => {
    const doc = new Y.Doc();
    const paragraph: UnknownNode = {
      type: "paragraph",
      attrs: { id: "aaaaaaaaaaaa" },
    };
    doc
      .getXmlFragment(FRAGMENT)
      .insert(0, createTypes([paragraph, paragraph, { type: "paragraph" }]));
    const source = { format: 1, updates: [Y.encodeStateAsUpdate(doc)] };
    const { page } = open(source);
    expect(checkPage(page).ok).toBe(true);
    expect(page.content[0].attrs.id).toBe("aaaaaaaaaaaa");
    expect(open(source).page).toEqual(page);
  });

  it("fails for damaged bytes", () => {
    const updates = [new Uint8Array([1, 1, 1])];
    expect(openPage({ format: 1, updates })).toEqual({
      ok: false,
      error: { code: "invalid_state" },
    });
  });
});

describe("a page in format 0", () => {
  const legacy = (markdown: string, pageId = "page-1"): Source => ({
    format: 0,
    pageId,
    markdown,
  });
  const markdown = "# Titel\n\nEin Absatz.\n\n- eins\n- zwei\n";

  it("is the same every time, and different for every page", () => {
    const states = [1, 2].map(
      () =>
        write({ base: legacy(markdown), markdown: "neu" }).converted as never,
    );
    expect(states[0]).toEqual(states[1]);
    const { page } = open(legacy(markdown));
    expect(open(legacy(markdown)).page).toEqual(page);
    const ids = (it: unknown) => nodesIn(it).map(({ attrs }) => attrs?.id);
    const other = ids(open(legacy(markdown, "page-2")).page);
    expect(ids(page).filter((id) => id && other.includes(id))).toEqual([]);
    expect(open(legacy(markdown)).render("markdown")).toBe(markdown);
  });

  it("can be changed by two who have read it before anyone has written", () => {
    const base = legacy(markdown);
    const a = write({
      base,
      markdown: markdown.replace("Ein Absatz", "Ein kurzer Absatz"),
    });
    const b = write({ base, markdown: markdown.replace("zwei", "zwei, drei") });
    const current = after(
      { format: 1, updates: [a.converted!] },
      a.change!.update,
    );
    const { change } = merged(
      mergeWrite({
        current,
        plan: b.plan!,
        changedBlocks: a.change!.blocks,
      }),
    );
    expect(pageToMarkdown(pageOf(after(current, change.update)))).toBe(
      "# Titel\n\nEin kurzer Absatz.\n\n- eins\n- zwei, drei\n",
    );
  });

  it("loses no text, whatever stands in it", () => {
    for (const text of [
      "::unsupported[Umfrage]{#abcdefghijkl} und\n\n::unsupported[Umfrage]",
      "- [ ] :unsupported[Umfrage]{#abcdefghijkl}",
      "<b>roh</b> ::unbekannt[Text]",
    ]) {
      const { page } = open(legacy(text));
      expect(checkPage(page).ok).toBe(true);
      expect(textOf(page)).toMatch(/Umfrage|roh.*Text/);
    }
    expect(open(legacy("")).page).toEqual({
      formatVersion: FORMAT_VERSION,
      type: "doc",
    });
  });

  it("is one code block if the text is beyond a limit", () => {
    for (const text of [
      "a\n\n".repeat(6_000),
      `${">".repeat(40)} tief\r\nund weiter`,
      "*a* ".repeat(2_000),
    ]) {
      const { page } = open(legacy(text));
      expect(checkPage(page).ok).toBe(true);
      expect(page.content).toHaveLength(1);
      expect(textOf(page)).toBe(text.replaceAll("\r\n", "\n"));
    }
  });

  it("takes every page as Markdown", () => {
    for (let seed = 0; seed < 25; seed++) {
      const page = canonical(randomPage(createRandom(seed)));
      const { page: read } = open(legacy(pageToMarkdown(page)));
      expect(checkPage(read).ok).toBe(true);
    }
  });
});
