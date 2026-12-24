import { describe, expect, it } from "vitest";
import {
  PAGE_EXECUTION_RESULTS,
  PAGE_IMPORT_ERRORS,
  PAGE_IMPORT_STATUSES,
  PAGE_PROBLEM_CODES,
} from "@/lib/import/pages/rules";
import {
  contentErrorText,
  ERROR_TEXTS,
  linkText,
  noteText,
  problemText,
  RESULT_LABELS,
  STATUS_LABELS,
} from "./messages";

const plain = (text: string | undefined) => {
  expect(text).toBeTruthy();
  expect(text).not.toMatch(/[;–—_]/);
};

describe("the texts of the import", () => {
  it("has plain words for every code", () => {
    PAGE_IMPORT_STATUSES.forEach((code) => plain(STATUS_LABELS[code]));
    PAGE_IMPORT_ERRORS.forEach((code) => plain(ERROR_TEXTS[code]));
    PAGE_EXECUTION_RESULTS.forEach((code) => plain(RESULT_LABELS[code]));
    PAGE_PROBLEM_CODES.forEach((code) =>
      plain(problemText({ code, field: null })),
    );
  });

  it("names the part, the line and a fallback", () => {
    expect(problemText({ code: "conflict", field: "title" })).toMatch(
      /^Titel:/,
    );
    expect(noteText({ code: "new_code", line: 4 })).toContain("Zeile 4");
    expect(contentErrorText({ code: "unknown", line: 2 })).toContain("Zeile 2");
    expect(
      linkText({ line: 1, text: "[[a]]", kind: "page", reason: "ambiguous" }),
    ).toBe("Zeile 1, Seite „[[a]]“: Es gibt mehrere mögliche Ziele.");
  });

  it("counts blocks in an archive of pages and leaves out an empty title", () => {
    expect(
      linkText(
        { line: 2, text: "", kind: "page", reason: "outside" },
        "Baustein",
      ),
    ).toMatch(/^Baustein 2, Seite: /);
    expect(noteText({ code: "new_code", line: 4 }, "Baustein")).toContain(
      "Baustein 4",
    );
  });
});
