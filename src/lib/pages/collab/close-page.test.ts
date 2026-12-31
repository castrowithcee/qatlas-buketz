import { describe, expect, it } from "vitest";
import { examplePage } from "../format/example-page";
import { createRandom, randomPage } from "../format/random-page";
import type { Page } from "../format/types";
import { checkPage } from "../format/validate";
import { closePage, leadsInside } from "./close-page";
import { openPage, renderPage, type RenderInput } from "./output";

const INSTANCE = "https://qatlas-one.example";
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [PLACE, WORKSPACE, SHOWN, HIDDEN] = [1, 2, 3, 4].map(uuid) as [
  string,
  string,
  string,
  string,
];
const inside = `/workspaces/${WORKSPACE}/wissen/${PLACE}/seiten/${HIDDEN}`;

const id = (n: number) => `block000000${n}`;
const node = (type: string, attrs?: object, content?: object[]) => ({
  type,
  ...(attrs && { attrs }),
  ...(content && { content }),
});
const text = (value: string, href?: string) => ({
  type: "text",
  text: value,
  ...(href && {
    marks: [{ type: "bold" }, { type: "link", attrs: { href } }],
  }),
});
const p = (n: number, ...content: object[]) =>
  node("paragraph", { id: id(n) }, content);
const doc = (...content: object[]) =>
  ({ formatVersion: 1, type: "doc", content }) as unknown as Page;

const close = (page: Page, visible: RenderInput["titles"] = []) =>
  closePage(page, visible, INSTANCE);

describe("an address that leads into this instance", () => {
  it.each([
    inside,
    INSTANCE,
    `${INSTANCE}${inside}`,
    `https://QATLAS-ONE.example:443${inside}`,
    "https://qatlas-one.example./suche",
    `http://qatlas-one.example/papierkorb?ort=${PLACE}`,
    // Under a former address of the instance, and inside of another one.
    `https://alt.example${inside}`,
    `https://alt.example/%77orkspaces/${WORKSPACE}`,
    `https://weiter.example/?url=${encodeURIComponent(INSTANCE + inside)}`,
    `https://alt.example/api/v1/files/${HIDDEN}/content`,
    `https://alt.example/papierkorb?ort=${PLACE}`,
    "/konto",
    undefined,
  ])("%s", (href) => {
    expect(leadsInside(href, INSTANCE)).toBe(true);
  });

  it.each([
    "https://example.org/a%zz",
    "https://qatlas-one.example.org/",
    `https://example.org/workspaces/name/${PLACE}`,
    "https://example.org/api/v1/docs",
    `mailto:${"post"}@qatlas-one.example`,
    `tel:${"110"}`,
  ])("is not %s", (href) => {
    expect(leadsInside(href, INSTANCE)).toBe(false);
  });
});

describe("a page for whoever has a share", () => {
  it("holds nothing of links into this instance", () => {
    const secret = "Geheimes Projekt";
    const page = close(
      doc(
        p(
          1,
          text("siehe "),
          text("Geheimes ", inside),
          text("Projekt", inside),
          text(" und "),
          text("dort", "https://example.org/"),
          node("weblink", { href: INSTANCE + inside, title: secret }),
          node("weblink", { href: "https://example.org/x", title: "Fremd" }),
        ),
        node("bookmark", { id: id(2), href: INSTANCE + inside, title: secret }),
        node("bookmark", { id: id(3), href: "https://example.org/y" }),
        node("columns", { id: id(4) }, [
          node("column", { id: id(5) }, [p(6, text(secret, inside))]),
          node("column", { id: id(7) }, [p(8)]),
        ]),
      ),
    );
    expect(page).toEqual(
      doc(
        p(
          1,
          text("siehe "),
          text("Keine Berechtigung"),
          text(" und "),
          text("dort", "https://example.org/"),
          text("Keine Berechtigung"),
          node("weblink", { href: "https://example.org/x", title: "Fremd" }),
        ),
        p(2, text("Keine Berechtigung")),
        node("bookmark", { id: id(3), href: "https://example.org/y" }),
        node("columns", { id: id(4) }, [
          node("column", { id: id(5) }, [p(6, text("Keine Berechtigung"))]),
          node("column", { id: id(7) }, [p(8)]),
        ]),
      ),
    );
    expect(checkPage(page).ok).toBe(true);
  });

  it("holds of what is unknown only the type", () => {
    const strange = { secret: HIDDEN };
    const page = close(
      doc(
        node("hologram", { id: id(1), ...strange }, [p(2, text(HIDDEN))]),
        node("paragraph", { id: id(3), ...strange }, [
          { ...text("Wort"), marks: [{ type: "glow", attrs: strange }] },
          node("sticker", strange),
        ]),
      ),
    );
    expect(JSON.stringify(page)).not.toContain(HIDDEN);
    expect(page.content).toMatchObject([
      { type: "hologram" },
      { content: [{ text: "Wort" }, { type: "sticker" }] },
    ]);
    expect(checkPage(page).ok).toBe(true);
  });

  it("stays valid, whatever it held", () => {
    const pages = [examplePage()];
    const random = createRandom(199);
    for (let n = 0; n < 200; n++) pages.push(randomPage(random));
    for (const page of pages) {
      const { issues } = checkPage(close(page)) as { issues?: unknown };
      expect(issues).toBeUndefined();
    }
  });

  it("is what Markdown and HTML are made of", () => {
    const opened = openPage({
      json: JSON.stringify(
        doc(
          p(
            1,
            node("reference", { kind: "page", target: SHOWN }),
            node("reference", { kind: "page", target: HIDDEN }),
            node("mention", { account: HIDDEN }),
          ),
          node("image", { id: id(2), file: SHOWN, alt: "Plan" }),
          node("image", { id: id(3), file: HIDDEN }),
          node("file", { id: id(4), file: SHOWN }),
          node("base", { id: id(5), base: HIDDEN }),
          node("bookmark", { id: id(6), href: inside, title: "Geheim" }),
        ),
      ),
    });
    if (!opened.ok) throw new Error(opened.error.code);
    const { page } = opened;
    const render = (as: "markdown" | "html") => {
      const result = renderPage({
        page,
        as,
        titles: [
          {
            kind: "page",
            id: SHOWN,
            title: "Preise",
            href: `/workspaces/${WORKSPACE}/geteilt/${SHOWN}`,
          },
          {
            kind: "file",
            id: SHOWN,
            title: "plan.png",
            content: `/api/v1/shared-pages/${uuid(5)}/files/${SHOWN}/content`,
          },
        ],
        closedFor: INSTANCE,
      });
      if (!result.ok) throw new Error(result.error.code);
      return new TextDecoder().decode(result.text);
    };
    const html = render("html");
    expect(html).toContain(
      `<a href="/workspaces/${WORKSPACE}/geteilt/${SHOWN}">Preise</a>`,
    );
    const content = `/api/v1/shared-pages/${uuid(5)}/files/${SHOWN}/content`;
    expect(html).toContain(`<img src="${content}" alt="Plan"`);
    expect(html).toContain(`<a href="${content}">plan.png</a>`);
    expect(html).not.toContain("/api/v1/files/");
    for (const output of [html, render("markdown")]) {
      expect(output).toContain("Keine Berechtigung");
      expect(output).toContain("Preise");
      expect(output).not.toMatch(new RegExp(`${HIDDEN}|${PLACE}|Geheim`));
    }
  });
});
