// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ViewSource } from "../aufgaben/view-options";
import { Cell, type TableTask } from "./cells";

afterEach(cleanup);

const source = {
  me: "a",
  statuses: [],
  types: [],
  labels: [],
  sections: [],
  peopleScope: { kind: "search_filter" },
  people: [],
  fields: [
    {
      fieldId: "n",
      name: "Zahl",
      description: "",
      type: "number",
      archived: false,
      options: [],
    },
    {
      fieldId: "c",
      name: "Haken",
      description: "",
      type: "checkbox",
      archived: false,
      options: [],
    },
  ],
} satisfies ViewSource;

const shown = (column: string, customFields: TableTask["customFields"]) =>
  render(
    <Cell
      column={column}
      source={source}
      task={{ customFields } as TableTask}
    />,
  ).container.textContent;

describe("Cell", () => {
  it("tells an empty value, the number 0 and Nein apart", () => {
    expect(shown("feld.n", {})).toBe("–Ohne Wert");
    cleanup();
    expect(shown("feld.n", { n: 0 })).toBe("0");
    cleanup();
    expect(shown("feld.c", { c: false })).toBe("Nein");
  });
});
