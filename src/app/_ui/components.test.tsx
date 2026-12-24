import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "./button";
import { Chip } from "./chip";
import { DataTable } from "./data-table";
import { EmptyState } from "./empty-state";
import { PageHeader } from "./page-header";
import { Progress } from "./progress";

describe("page header, table, chip and empty state", () => {
  it("has one heading and keeps the name of a compact action", () => {
    const html = renderToStaticMarkup(
      <PageHeader
        title="Projekte"
        back={{ href: "/", label: "Zurück" }}
        action={
          <Button compact icon="plus">
            Projekt
          </Button>
        }
      />,
    );
    expect(html).toMatch(/<h1[^>]*>Projekte<\/h1>/);
    expect(html).toContain('aria-label="Zurück"');
    expect(html).toContain('<span class="max-md:sr-only">Projekt</span>');
  });

  it("keeps a table with name, subline, columns and row menu", () => {
    const html = renderToStaticMarkup(
      <DataTable
        label="Projekte"
        rows={[{ id: "1" }]}
        name={() => "Relaunch"}
        href={() => "/p/1"}
        subline={() => "2 von 9 erledigt"}
        columns={[
          { key: "state", title: "Stand", render: () => "Neu", keep: true },
          { key: "lead", title: "Leitung", render: () => "Anna" },
        ]}
        menu={() => <Button icon="more" label="Aktionen für Relaunch" />}
      />,
    );
    for (const part of [
      'role="table"',
      'role="rowheader"',
      'href="/p/1"',
      "2 von 9 erledigt",
      "Aktionen für Relaunch",
    ]) {
      expect(html).toContain(part);
    }
    expect(html.match(/<td[^>]*max-md:hidden/g)).toHaveLength(1);
  });

  it("groups rows, sorts by headings and lets the caller replace the name", () => {
    const html = renderToStaticMarkup(
      <DataTable
        label="Projekte"
        groups={[
          { key: "a", title: "Neu (1)", rows: [{ id: "1" }], footer: "Mehr" },
          { key: "b", title: "Alt (1)", rows: [{ id: "2" }] },
        ]}
        name={({ id }) => `Projekt ${id}`}
        nameSort={{ href: "/p?richtung=ab", sorted: "ascending" }}
        renderName={({ id }, usual) => (id === "1" ? <input /> : usual)}
        columns={[
          {
            key: "state",
            title: "Stand",
            render: () => "x",
            sort: { href: "/s" },
          },
        ]}
      />,
    );
    expect(html.match(/<tbody/g)).toHaveLength(2);
    expect(html).toMatch(/<th[^>]*scope="rowgroup"[^>]*colSpan="2"[^>]*>Neu/i);
    expect(html).toMatch(
      /<th[^>]*aria-sort="ascending"[^>]*><a[^>]*\/p\?richtung/,
    );
    expect(html.match(/aria-sort/g)).toHaveLength(1);
    expect(html).toContain("<input/>");
    expect(html).not.toContain("Projekt 1");
    expect(html).toContain("Projekt 2");
  });

  it("explains a column behind a sign, which is no part of its name", () => {
    const html = renderToStaticMarkup(
      <DataTable
        label="Weine"
        rows={[]}
        head={{ title: "Wein", hint: "Wie er heißt" }}
        name={() => ""}
        columns={[
          { key: "a", title: "Preis", hint: "Mit Steuer", render: () => "" },
          { key: "b", title: "Ort", hint: "", render: () => "" },
        ]}
      />,
    );
    expect(html).toMatch(/<th[^>]*aria-label="Wein"[^>]*>Wein</);
    expect(html).toContain('aria-label="Beschreibung von Preis"');
    expect(html).toContain("Mit Steuer");
    expect(html.match(/popover="auto"/g)).toHaveLength(2);
  });

  it("says the progress in words, also without tasks", () => {
    const text = (done: number, total: number) =>
      renderToStaticMarkup(
        <Progress done={done} total={total} empty="Keine Aufgaben" />,
      ).replace(/<[^>]+>/g, "");
    expect(text(2, 9)).toBe("2 von 9 erledigt");
    expect(text(0, 0)).toBe("Keine Aufgaben");
  });

  it("shows chip and empty state with their one action", () => {
    expect(
      renderToStaticMarkup(<Chip tone="notice">Gefährdet</Chip>),
    ).toContain("Gefährdet");
    const empty = renderToStaticMarkup(
      <EmptyState title="Leer" action={<Button>Anlegen</Button>}>
        Noch nichts da.
      </EmptyState>,
    );
    expect(empty).toMatch(/<h2[^>]*>Leer<\/h2>/);
    expect(empty.match(/<button/g)).toHaveLength(1);
  });
});
