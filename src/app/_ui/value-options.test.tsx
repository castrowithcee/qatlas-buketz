// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Select } from "./choice";
import { FieldInput } from "./field-input";
import { selectOf } from "./select-test";
import { personOptions, valueOptions } from "./value-options";

afterEach(cleanup);

const look = () => screen.getByRole("combobox");

it("shows a status with the sign of its place among all of them", () => {
  const statuses = ["Offen", "In Arbeit", "In Prüfung"].map((name) => ({
    id: name,
    name,
    category: "open",
    color: "purple",
  }));
  // Only the last one is offered.
  const options = valueOptions(statuses.slice(2), statuses);
  render(<Select label="Status" options={options} />);
  expect(look().textContent).toBe("In Prüfung");
  expect(look().querySelector("[data-mark=review]")).not.toBeNull();
  expect(look().querySelector("[style*='--ink-purple']")).not.toBeNull();
});

it("shows an option of a field with its color, also one that is no longer offered", () => {
  render(
    <FieldInput
      type="single_select"
      name="art"
      label="Art"
      value="a"
      options={[
        { id: "a", name: "Rot", color: "red", active: false },
        { id: "b", name: "Grün", color: "green" },
        { id: "c", name: "Alt", color: "gray", active: false },
      ]}
    />,
  );
  expect(look().querySelector("[style*='--label-red']")).not.toBeNull();
  const names = [...selectOf(look()).options].map(({ text }) => text);
  expect(names).toEqual(["Kein Wert", "Rot", "Grün"]);
});

it("shows a priority as a chip and a person with a circle, named only once", () => {
  const priority = valueOptions([
    { id: "a", name: "Dringend", tone: "negative" },
  ]);
  render(<Select label="Priorität" options={priority} />);
  expect(look().querySelector(".text-negative")!.textContent).toBe("Dringend");
  cleanup();
  render(
    <Select
      label="Person"
      options={personOptions([{ id: "a", name: "Anna" }])}
    />,
  );
  expect(look().querySelector("[data-kind=account]")).not.toBeNull();
});
