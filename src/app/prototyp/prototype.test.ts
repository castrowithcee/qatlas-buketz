import { describe, expect, it } from "vitest";
import { DOCUMENTS, FIELDS, STATUSES, TASKS } from "./data";
import { diffLines } from "./diff";
import { joinSections, splitSections } from "./sections";

describe("version comparison", () => {
  it("marks only the changed words of a changed line", () => {
    const lines = diffLines("# A\n\nalt und gut", "# A\n\nneu und gut\n\nmehr");
    expect(lines.map((line) => line.kind)).toEqual([
      "same",
      "removed",
      "added",
      "added",
    ]);
    expect(lines[1]!.words).toEqual([
      { kind: "removed", text: "alt " },
      { kind: "same", text: "und " },
      { kind: "same", text: "gut" },
    ]);
  });

  it("reports no change between equal texts", () => {
    expect(diffLines("a\nb", "a\nb").every((l) => l.kind === "same")).toBe(
      true,
    );
  });
});

describe("sections of a document", () => {
  it("joins back to the same text", () => {
    for (const { versions } of DOCUMENTS) {
      for (const { text } of versions) {
        expect(joinSections(splitSections(text))).toBe(text);
      }
    }
  });
});

describe("sample data", () => {
  it("refers only to objects that exist", () => {
    const tasks = new Set(TASKS.map((t) => t.id));
    const documents = new Set(DOCUMENTS.map((d) => d.id));
    const fields = new Set(FIELDS.map((f) => f.id));
    expect(tasks.size).toBe(TASKS.length);
    for (const task of TASKS) {
      expect(STATUSES.some((s) => s.id === task.status)).toBe(true);
      for (const id of [...task.dependsOn, task.parent ?? task.id]) {
        expect(tasks).toContain(id);
      }
      for (const id of task.documents) expect(documents).toContain(id);
      for (const id of Object.keys(task.fields)) expect(fields).toContain(id);
    }
  });
});
