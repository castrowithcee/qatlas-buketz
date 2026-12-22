// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FilterButton, FilterChips, type FilterValue } from "./filter";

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
});
