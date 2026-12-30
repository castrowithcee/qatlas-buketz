import { describe, expect, it } from "vitest";
import { analyzeCsv, convertCsv } from "../import/columns";
import { openCsv } from "../import/csv";
import { pageFile } from "./frontmatter";
import { safeBaseName, uniqueNames } from "./names";
import { csvHeader, csvRow, type ExportedTask } from "./tasks-csv";

describe("file names", () => {
  it("takes nothing that a path or Windows takes", () => {
    for (const title of [
      "../../etc/passwd",
      'a\\b:c*d?e"f<g>h|i\u0000j\u202ek',
      "..",
      " . ",
      "CON",
      "nul.txt",
      "Com1 ",
      "x".repeat(300),
      "ü".repeat(300),
    ]) {
      const name = safeBaseName(title, "Seite");
      expect(name).not.toMatch(/[/\\<>:"|?*\p{Cc}\p{Cf}]|\.\.|^[. ]|[. ]$/u);
      expect(name).not.toMatch(/^(con|nul|com1)(\.|$)/i);
      expect(Buffer.byteLength(name)).toBeLessThanOrEqual(101);
      expect(name).not.toBe("");
    }
  });

  it("is unique whatever the case", () => {
    const unique = uniqueNames();
    expect([
      unique("Plan", ".md"),
      unique("plan", ".md"),
      unique("PLAN (2)", ".md"),
    ]).toEqual(["Plan.md", "plan (2).md", "PLAN (2) (2).md"]);
  });
});

describe("the Markdown file", () => {
  it("has a front matter that no title breaks out of", () => {
    const file = pageFile(
      {
        id: "1",
        title: 'a: "b"\n---\n\u2028\u0085',
        type: "Notiz",
        labels: ["x", 'a, "b"'],
        fields: [],
      },
      Buffer.from("# Text\n"),
    ).toString();
    expect(file).toBe(
      '---\ntitle: "a: \\"b\\"\\n---\\n\\u2028\\u0085"\ntype: "Notiz"\nlabels: ["x", "a, \\"b\\""]\nid: "1"\n---\n\n# Text\n',
    );
  });
});

describe("the Markdown file of a page with values of fields", () => {
  it("holds them in the front matter", () => {
    const file = pageFile(
      {
        ...{ id: "1", title: "A", type: "Notiz", labels: [] },
        fields: [
          { name: "a: b", type: "text", value: "x\n---\n" },
          { name: "Zahl", type: "number", value: 1.5 },
          { name: "Wahl", type: "multi_select", value: ["x", '"y"'] },
          { name: "Fertig", type: "checkbox", value: false },
          { name: "Von", type: "person", value: null },
        ],
      },
      Buffer.from(""),
    ).toString();
    expect(file).toBe(`---
title: "A"
type: "Notiz"
labels: []
id: "1"
fields:
  - name: "a: b"
    type: "text"
    value: "x\\n---\\n"
  - name: "Zahl"
    type: "number"
    value: 1.5
  - name: "Wahl"
    type: "multi_select"
    value: ["x", "\\"y\\""]
  - name: "Fertig"
    type: "checkbox"
    value: false
  - name: "Von"
    type: "person"
    value: null
---

`);
  });
});

describe("the CSV", () => {
  const fields = [
    { id: "n", name: "Aufwand", type: "number" as const },
    { id: "m", name: "@Wahl", type: "multi_select" as const },
    { id: "c", name: "Fertig", type: "checkbox" as const },
  ];
  const names = {
    status: new Map([["s", "=Offen"]]),
    type: new Map(),
    label: new Map([["l", "+a|b"]]),
    person: new Map([["p", "-Pia"]]),
    option: new Map([["o", "x, y"]]),
  };
  const task: ExportedTask = {
    id: "t1",
    shortId: "WEB-1",
    title: '=HYPERLINK("x")',
    description: 'Zeile\n- Punkt\n\t"zwei"; =3',
    status: "s",
    type: null,
    priority: "high",
    labels: ["l"],
    assignee: "p",
    agent: { name: "Claude", account: { name: "Pia" } },
    planned: { date: "2026-03-01" },
    deadline: { at: "2026-03-01T09:00:00.000Z", timeZone: "Europe/Berlin" },
    milestone: true,
    customFields: { n: -5, m: ["o"], c: false },
    parent: { id: "t0" },
    hiddenParent: false,
    blockedBy: [{ id: "t0" }, { id: "elsewhere" }],
    hiddenDependencies: { blockedBy: 2 },
  };

  it("comes back through the import without loss, for every delimiter", () => {
    const ids = new Set(["t0", "t1"]);
    for (const delimiter of [",", ";", "\t"] as const) {
      const root: ExportedTask = {
        ...task,
        id: "t0",
        shortId: "WEB-2",
        parent: null,
        blockedBy: [],
      };
      const text = [
        csvHeader(fields, delimiter).slice(1),
        csvRow(root, fields, names, ids, delimiter),
        csvRow(task, fields, names, ids, delimiter),
      ].join("");
      const { header } = openCsv(text, delimiter);
      const column = (name: string) => header.indexOf(name) + 1;
      // Behind all others, and nothing the import takes for an id.
      expect(header.slice(-2)).toEqual(["Agent", "Kurz-ID"]);
      expect(analyzeCsv(text, delimiter).columns.at(-1)).toMatchObject({
        examples: ["WEB-2", "WEB-1"],
        suggestion: null,
      });
      expect(analyzeCsv(text, delimiter).columns.at(-2)).toMatchObject({
        examples: ["Claude (Pia)", "Claude (Pia)"],
        suggestion: null,
      });
      const { file, csv } = convertCsv(
        text,
        {
          source: "test",
          delimiter,
          columns: [
            { column: 1, to: "originId" },
            { column: column("Titel"), to: "title" },
            { column: column("Beschreibung"), to: "description" },
            { column: column("Status"), to: "status" },
            { column: column("Etiketten"), to: "labels" },
            { column: column("Zuständig"), to: "assignee" },
            { column: column("Fällig"), to: "deadline" },
            { column: column("Meilenstein"), to: "milestone" },
            { column: column("Hauptaufgabe"), to: "parent" },
            { column: column("Blockiert von"), to: "blockedBy" },
            { column: column("Aufwand"), to: "customField", type: "number" },
            { column: column("@Wahl"), to: "customField", type: "list" },
            { column: column("Fertig"), to: "customField", type: "boolean" },
          ],
          dateFormat: "yyyy-mm-dd",
          listSeparator: ",",
          decimalSeparator: ".",
          priorityValues: [],
          booleanValues: [],
        },
        () => "x",
      );
      expect(csv.skipped).toEqual([]);
      expect(file.tasks[1]).toEqual({
        id: "t1",
        title: task.title,
        description: task.description,
        status: "=Offen",
        labels: ["+a|b"],
        assignee: "-Pia",
        deadline: task.deadline,
        milestone: true,
        parent: "t0",
        blockedBy: ["t0"],
        customFields: [
          { name: "Aufwand", value: -5 },
          { name: "@Wahl", value: ["x, y"] },
          { name: "Fertig", value: false },
        ],
      });
    }
  });
});
