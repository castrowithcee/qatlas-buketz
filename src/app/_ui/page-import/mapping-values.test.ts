import { describe, expect, it } from "vitest";
import { mappingChanges, overwriteChoice } from "./mapping-values";

const formOf = (entries: [string, string][]) => {
  const form = new FormData();
  for (const [name, value] of entries) form.append(name, value);
  return form;
};

describe("the values of the import forms", () => {
  it("sends only the types that changed", () => {
    const changes = mappingChanges(
      formOf([
        ["version", "3"],
        ["source.0", "Notiz"],
        ["initial.0", "t1"],
        ["target.0", "t1"],
        ["source.1", "Idee"],
        ["initial.1", "t1"],
        ["target.1", ""],
        ["defaultType", ""],
        ["parentId", "p1"],
      ]),
    );
    expect(changes).toEqual({
      version: 3,
      types: [{ source: "Idee", target: null }],
      defaultType: null,
      parentId: "p1",
      keepOriginals: false,
    });
  });

  it("reads what to overwrite", () => {
    expect(overwriteChoice(formOf([]))).toBeUndefined();
    expect(
      overwriteChoice(
        formOf([
          ["chosen", "2"],
          ["chosen", "5"],
        ]),
      ),
    ).toEqual([2, 5]);
    expect(
      overwriteChoice(
        formOf([
          ["all", "on"],
          ["chosen", "2"],
        ]),
      ),
    ).toBe("different");
  });
});
