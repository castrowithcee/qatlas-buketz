import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PageComparison } from "@/lib/pages/collab";
import { PageComparisonView } from "./page-comparison";
import type { FieldChanges } from "./page-field-data";

const side = (number: number) => ({
  number,
  title: "T",
  labels: [],
  type: "t",
  customFields: {},
});
const show = (
  part: Partial<PageComparison>,
  fields: FieldChanges = { shown: [], hidden: false },
) =>
  renderToStaticMarkup(
    <PageComparisonView
      comparison={{
        from: side(1),
        to: side(2),
        title: null,
        rows: [],
        omitted: 0,
        ...part,
      }}
      labelName={(id) => id.toUpperCase()}
      fields={fields}
    />,
  );

describe("PageComparisonView", () => {
  it("says in words what happened to each block", () => {
    const shown = show({
      rows: [
        {
          change: "changed",
          id: "a",
          type: "paragraph",
          before: "<p>Alt</p>",
          after: '<p data-change="changed">Neu</p>',
          blocks: [
            {
              id: "a",
              type: "paragraph",
              change: ["changed"],
              differs: ["text", "attributes"],
              attributes: ["color"],
            },
          ],
        },
        {
          change: "moved",
          id: "b",
          type: "heading",
          before: "<h3>Weg</h3>",
          after: null,
          blocks: [],
        },
        {
          change: "added",
          id: "c",
          type: "table",
          before: null,
          after: "<p>x</p>",
          blocks: [],
        },
      ],
    });
    expect(shown).toContain("Geändert: Absatz");
    expect(shown).toContain("Absatz geändert (Text; Eigenschaften: Farbe)");
    expect(shown).toContain('aria-label="Vorher"');
    expect(shown).toContain("Verschoben: stand bisher hier: Überschrift");
    expect(shown).toContain("Neu: Tabelle");
  });

  it("folds what is the same, and loads it only when asked", () => {
    const folded = show({
      rows: [{ change: "unchanged", count: 2000, html: null }],
    });
    expect(folded).toContain("2000 unveränderte Bausteine");
    expect(folded).not.toContain("<details");
    expect(folded).toContain("nichts geändert");
    const loaded = show({
      rows: [{ change: "unchanged", count: 1, html: "<p>Gleich</p>" }],
    });
    expect(loaded).toContain("<details>");
    expect(loaded).toContain("<p>Gleich</p>");
  });

  it("names the labels that came and went", () => {
    const shown = show({
      from: { ...side(1), labels: ["a", "b"] },
      to: { ...side(2), labels: ["b", "c"] },
    });
    expect(shown).toContain("Etiketten geändert");
    expect(shown).toContain("<del>A</del><ins>C</ins>");
    expect(shown).not.toContain("nichts geändert");
    expect(show({})).not.toContain("Etiketten geändert");
    expect(show({})).toContain("nichts geändert");
  });

  it("names the values that changed, and tells of those the reader does not see", () => {
    const change = { name: "Stand", before: "Offen", after: "Fertig" };
    const shown = show({}, { shown: [change], hidden: false });
    expect(shown).toContain("Eigenschaften geändert");
    expect(shown).toContain("<del>Offen</del><ins>Fertig</ins>");
    expect(shown).not.toContain("nicht siehst");
    expect(shown).not.toContain("nichts geändert");
    const added = { name: "Etat", before: null, after: "12,5" };
    expect(show({}, { shown: [added], hidden: true })).toMatch(
      /Etat<\/dt><dd[^>]*><ins>12,5<\/ins><\/dd>.*Auch Felder, die du nicht siehst/,
    );
    const hidden = show({}, { shown: [], hidden: true });
    expect(hidden).toContain("Felder, die du nicht siehst");
    expect(hidden).not.toContain("nichts geändert");
  });

  it("shows a changed title and what was left out", () => {
    const shown = show({
      title: [
        { change: "removed", text: "Alt" },
        { change: "added", text: "Neu <x>" },
      ],
      omitted: 3,
    });
    expect(shown).toContain("<del>Alt</del><ins>Neu &lt;x&gt;</ins>");
    expect(shown).toContain("Nicht angezeigte Teile: 3.");
  });
});
