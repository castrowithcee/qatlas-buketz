import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LastChange, PageBodyView } from "./page-content";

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
});

describe("PageBodyView", () => {
  const heading = (id: string, level: number, text: string) => ({
    id,
    level,
    text,
  });

  it("offers the headings to jump to above the content", () => {
    const shown = renderToStaticMarkup(
      <PageBodyView
        body={{
          status: "ok",
          html: '<h3 id="block-a">Eins</h3>',
          headings: [
            heading("block-a", 1, "Eins"),
            heading("block-b", 2, "Zwei <x>"),
          ],
        }}
      />,
    );
    expect(shown).toContain('<nav aria-label="Gliederung">');
    expect(shown).toContain('href="#block-b"');
    expect(shown).toContain("Zwei &lt;x&gt;");
    expect(shown).toContain('<h3 id="block-a">Eins</h3>');
  });

  it("says that a page is empty", () => {
    const shown = renderToStaticMarkup(
      <PageBodyView body={{ status: "ok", html: "", headings: [] }} />,
    );
    expect(shown).toContain("noch keinen Inhalt");
  });
});
