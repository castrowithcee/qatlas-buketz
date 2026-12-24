import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LastChange, ShortLastChange } from "./last-change";
import { PageBodyView } from "./page-content";

const at = "2026-12-18T13:05:00.000Z";

describe("LastChange", () => {
  it("names who and when where the history may be read", () => {
    const shown = renderToStaticMarkup(
      <LastChange
        on="2026-12-18"
        at={at}
        by={{
          type: "agent",
          tokenName: null,
          account: { id: "1", name: "Anna" },
        }}
      />,
    );
    expect(shown).toContain(
      "Agent für Anna, zuletzt bearbeitet am 18. Dezember 2026 um 14:05",
    );
  });

  it("gives only the date without it", () => {
    const shown = renderToStaticMarkup(
      <LastChange on="2026-12-18" at={null} by={null} />,
    );
    expect(shown).toContain(">Zuletzt bearbeitet am 18. Dezember 2026</p>");
  });

  it("is as careful in its short form", () => {
    const short = (props: Parameters<typeof ShortLastChange>[0]) =>
      renderToStaticMarkup(<ShortLastChange {...props} />);
    const by = {
      type: "account" as const,
      tokenName: null,
      account: { id: "1", name: "Anna" },
    };
    // Already the next day where the account is.
    expect(
      short({ on: "2026-12-18", at: "2026-12-18T23:30:00Z", by }),
    ).toContain("Anna, 19.12.2026");
    expect(short({ on: "2026-12-18", at: null, by: null })).toBe("18.12.2026");
  });
});

describe("PageBodyView", () => {
  const heading = (id: string, level: number, text: string) => ({
    id,
    level,
    text,
  });

  it("offers the headings to jump to above the content, unless they stand beside it", () => {
    const body = {
      status: "ok" as const,
      html: '<h3 id="block-a">Eins</h3>',
      headings: [
        heading("block-a", 1, "Eins"),
        heading("block-b", 2, "Zwei <x>"),
      ],
    };
    const shown = renderToStaticMarkup(<PageBodyView body={body} />);
    expect(shown).toContain('<nav aria-label="Gliederung">');
    expect(shown).toContain('href="#block-b"');
    expect(shown).toContain("Zwei &lt;x&gt;");
    expect(shown).toContain('<h3 id="block-a">Eins</h3>');
    expect(
      renderToStaticMarkup(<PageBodyView body={body} hasOutline />),
    ).not.toContain("<nav");
  });

  it("says that a page is empty", () => {
    const shown = renderToStaticMarkup(
      <PageBodyView body={{ status: "ok", html: "", headings: [] }} />,
    );
    expect(shown).toContain("noch keinen Inhalt");
  });
});
