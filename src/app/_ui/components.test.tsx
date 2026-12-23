import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "./button";
import { Chip } from "./chip";
import { DataTable } from "./data-table";
import { EmptyState } from "./empty-state";
import { PageHeader } from "./page-header";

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
