import { describe, expect, it } from "vitest";
import { changedDecisions, csvOptionsOf, keyField } from "./form-values";

const formOf = (entries: Record<string, string>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(entries)) form.set(name, value);
  return form;
};

describe("the settings of a CSV import", () => {
  it("takes the chosen columns only and splits own values", () => {
    const options = csvOptionsOf(
      formOf({
        source: "tracker",
        "to.1": "title",
        "to.2": "",
        "to.3": "customField",
        "name.3": "Aufwand",
        "type.3": "number",
        timeZone: "",
        "priority.urgent": "P0, P1 ,",
        "boolean.false": "-",
      }),
    );
    expect(options.columns).toEqual([
      { column: 1, to: "title" },
      { column: 3, to: "customField", name: "Aufwand", type: "number" },
    ]);
    expect(options.timeZone).toBeUndefined();
    expect(options.priorityValues).toEqual([
      { source: "P0", priority: "urgent" },
      { source: "P1", priority: "urgent" },
    ]);
    expect(options.booleanValues).toEqual([{ source: "-", value: false }]);
  });
});

describe("the changed choices of a mapping", () => {
  it("leaves out what stays and reads the source back unchanged", () => {
    const source = 'Offen\r\n"neu"';
    const key = keyField({ kind: "status", field: null, source, target: null });
    const form = formOf({
      "key.0": key,
      "initial.0": "",
      "target.0": "-",
      "key.1": keyField({ kind: "label", field: null, source, target: null }),
      "initial.1": "a",
      "target.1": "a",
      "key.2": keyField({ kind: "person", field: null, source, target: null }),
      "initial.2": "",
      "target.2": "",
      "key.3": keyField({ kind: "type", field: null, source, target: null }),
      "initial.3": "-",
      "target.3": "b",
    });
    expect(changedDecisions(form)).toEqual([
      { kind: "status", field: null, source, target: null },
      { kind: "type", field: null, source, target: "b" },
    ]);
  });
});
