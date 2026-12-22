// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FieldType, FieldValue } from "@/lib/fields";
import { FieldInput } from "./field-input";

const options = [
  { id: "a", name: "A" },
  { id: "old", name: "Alt", active: false },
];
const people = [{ id: "p", name: "Anna" }];

/** What a form submits without any interaction. */
function submitted(type: FieldType, value?: FieldValue) {
  const { container } = render(
    <form>
      <FieldInput
        type={type}
        name="f"
        label="Feld"
        value={value}
        options={options}
        people={people}
      />
    </form>,
  );
  const data = new FormData(container.querySelector("form")!).getAll("f");
  cleanup();
  return data;
}

afterEach(cleanup);

describe("FieldInput", () => {
  it.each<[FieldType, FieldValue, string[]]>([
    ["text", "Zeile 1\nZeile 2", ["Zeile 1\nZeile 2"]],
    ["number", 0, ["0"]],
    ["date", "2026-02-28", ["2026-02-28"]],
    ["checkbox", false, ["false"]],
    ["checkbox", true, ["true"]],
    ["single_select", "old", ["old"]],
    ["multi_select", ["a", "old"], ["a", "old"]],
    ["person", "p", ["p"]],
  ])("submits a %s value %j", (type, value, expected) => {
    expect(submitted(type, value)).toEqual(expected);
  });

  it.each<FieldType>([
    "text",
    "number",
    "date",
    "checkbox",
    "single_select",
    "person",
  ])("keeps an empty %s apart from 0 and false", (type) => {
    expect(submitted(type, null)).toEqual([""]);
  });

  it("submits nothing for no chosen option and hides inactive ones", () => {
    expect(submitted("multi_select", null)).toEqual([]);
    const { queryByRole } = render(
      <FieldInput
        type="multi_select"
        name="f"
        label="Feld"
        options={options}
      />,
    );
    expect(queryByRole("checkbox", { name: "Alt" })).toBeNull();
  });
});
