import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { convertCsv } from "../import/columns";
import { openCsv } from "../import/csv";
import { pageFile } from "./frontmatter";
import { safeBaseName, uniqueNames } from "./names";
import { csvHeader, csvRow, type ExportedTask } from "./tasks-csv";
import { zip } from "./zip";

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
      { id: "1", title: 'a: "b"\n---\n\u2028\u0085', type: "Notiz" },
      Buffer.from("# Text\n"),
    ).toString();
    expect(file).toBe(
      '---\ntitle: "a: \\"b\\"\\n---\\n\\u2028\\u0085"\ntype: "Notiz"\nid: "1"\n---\n\n# Text\n',
    );
  });
});

describe("the ZIP", () => {
  it("is read by its directory and by unzip", async () => {
    async function* entries() {
      yield { name: "Übersicht.md", data: Buffer.from("a".repeat(1000)) };
      yield { name: "b.md", data: Buffer.from("zwei") };
    }
    const archive = Buffer.concat(await Array.fromAsync(zip(entries())));
    const end = archive.length - 22;
    expect(archive.readUInt16LE(end + 10)).toBe(2);
    const central = archive.readUInt32LE(end + 16);
    expect(archive.readUInt32LE(central)).toBe(0x02014b50);
    const size = archive.readUInt32LE(central + 20);
    const start = 30 + archive.readUInt16LE(26);
    expect(
      inflateRawSync(archive.subarray(start, start + size)).toString(),
    ).toBe("a".repeat(1000));
    let unzip = "";
    try {
      execFileSync("unzip", ["-v"], { stdio: "ignore" });
      unzip = "unzip";
    } catch {}
    if (unzip) {
      const directory = mkdtempSync(join(tmpdir(), "zip-"));
      const path = join(directory, "a.zip");
      writeFileSync(path, archive);
      execFileSync(unzip, ["-tq", path]);
      rmSync(directory, { recursive: true });
    }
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
    title: '=HYPERLINK("x")',
    description: 'Zeile\n- Punkt\n\t"zwei"; =3',
    status: "s",
    type: null,
    priority: "high",
    labels: ["l"],
    assignee: "p",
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
