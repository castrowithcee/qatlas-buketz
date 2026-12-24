import { describe, expect, it } from "vitest";
import {
  csvRequest,
  mappingDecisions,
  objectKey,
  overwriteChoice,
} from "./form-values";

const form = (entries: [string, string][]) => {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
};
const field = objectKey({
  kind: "field",
  table: "t",
  field: null,
  source: "f",
});

describe("mappingDecisions", () => {
  const entry = (choice: string, initial: string, type?: [string, string]) =>
    mappingDecisions(
      form([
        [`choice:${field}`, choice],
        [`initial:${field}`, initial],
        ...(type
          ? ([
              [`type:${field}`, type[0]],
              [`initialType:${field}`, type[1]],
            ] as [string, string][])
          : []),
      ]),
    );

  it("leaves out what nobody changed", () => {
    expect(entry("new", "new", ["text", "text"])).toEqual([]);
    expect(entry("skip", "skip")).toEqual([]);
  });

  it("sends a new type, an existing target and a skip", () => {
    expect(entry("new", "new", ["number", "text"])).toEqual([
      expect.objectContaining({
        action: "new",
        target: null,
        type: "number",
      }),
    ]);
    expect(entry("abc", "new", ["number", "text"])).toEqual([
      expect.objectContaining({
        action: "existing",
        target: "abc",
        type: null,
      }),
    ]);
    expect(entry("skip", "abc")[0]).toMatchObject({
      action: "skip",
      target: null,
    });
  });
});

describe("overwriteChoice", () => {
  it("is all, the chosen ones or nothing", () => {
    expect(overwriteChoice(form([["all", "on"]]))).toBe("different");
    expect(overwriteChoice(form([["chosen", '["t","1"]']]))).toEqual([
      { table: "t", id: "1" },
    ]);
    expect(overwriteChoice(form([]))).toBeUndefined();
  });
});

describe("csvRequest", () => {
  it("only looks again with another delimiter", () => {
    expect(
      csvRequest(
        form([
          ["intent", "detect"],
          ["delimiter", ";"],
          ["column.0", "1"],
        ]),
      ),
    ).toEqual({ delimiter: ";" });
  });

  it("leaves out skipped columns and keeps the format of numbers", () => {
    const request = csvRequest(
      form([
        ["intent", "read"],
        ["delimiter", ";"],
        ["decimalSeparator", ","],
        ["listSeparator", ""],
        ["tableName", "Lager"],
        ["column.0", "1"],
        ["use.0", "originId"],
        ["column.1", "2"],
        ["use.1", "skip"],
        ["column.2", "3"],
        ["use.2", "field"],
        ["name.2", "Preis"],
        ["type.2", "number"],
        ["format.2", '{"kind":"percent"}'],
      ]),
    );
    expect(request.listSeparator).toBe(",");
    expect(request.columns).toEqual([
      { column: 1, to: "originId" },
      {
        column: 3,
        to: "field",
        name: "Preis",
        type: "number",
        format: { kind: "percent" },
      },
    ]);
  });
});
