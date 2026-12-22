// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FilterButton,
  FilterChips,
  FilterFields,
  type FilterValue,
} from "./filter";

const groups = [
  { id: "status", name: "Status", options: [{ id: "o", name: "Offen" }] },
];

function Host() {
  const [value, onChange] = useState<FilterValue>({});
  const props = { groups, value, onChange };
  return (
    <>
      <FilterButton {...props} />
      <FilterChips {...props} />
    </>
  );
}

afterEach(cleanup);

describe("filter", () => {
  it("shows a chosen filter as a chip that removes it", () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Offen" }));
    fireEvent.click(screen.getByRole("button", { name: "Fertig" }));
    screen.getByRole("button", { name: "Filter (1)" });
    fireEvent.click(
      screen.getByRole("button", { name: "Filter Status: Offen entfernen" }),
    );
    expect(screen.queryByRole("list")).toBeNull();
    screen.getByRole("button", { name: "Filter" });
  });

  it("takes one value of a single group and typed values", () => {
    const changed = vi.fn();
    function Fields() {
      const [state, set] = useState<FilterValue>({});
      return (
        <FilterFields
          groups={[
            {
              id: "d",
              name: "Deadline",
              single: true,
              input: "date",
              options: [{ id: "ohne", name: "Ohne Deadline" }],
            },
          ]}
          value={state}
          onChange={(next) => {
            changed(next);
            set(next);
          }}
        />
      );
    }
    render(<Fields />);
    fireEvent.click(screen.getByRole("radio", { name: "Ohne Deadline" }));
    expect(changed).toHaveBeenLastCalledWith({ d: ["ohne"] });
    const input = screen.getByLabelText("Deadline: eigener Wert");
    fireEvent.change(input, { target: { value: "2027-02-01" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(changed).toHaveBeenLastCalledWith({ d: ["2027-02-01"] });
    screen.getByRole("radio", { name: "01.02.2027" });
    fireEvent.click(screen.getByRole("radio", { name: "Alle" }));
    expect(changed).toHaveBeenLastCalledWith({ d: [] });
  });
});
