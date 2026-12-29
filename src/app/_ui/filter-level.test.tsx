// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { DisplayChoices, DisplayOptions } from "./display-options";
import { filterLevel } from "./filter-level";
import { MenuItems } from "./menu";

afterEach(cleanup);

describe("filterLevel", () => {
  it("shows the values of a filter as they look once set", () => {
    const choices = {
      filters: [
        {
          id: "status",
          name: "Status",
          options: [{ id: "s", name: "Fertig", category: "done" }],
        },
        {
          id: "zustaendig",
          name: "Zuständig",
          isPeople: true,
          options: [{ id: "p", name: "Mara Vogt" }],
        },
      ],
    } as unknown as DisplayChoices;
    const items = ["status", "zustaendig"].flatMap(
      (field) =>
        filterLevel({
          choices,
          options: { filters: {} } as DisplayOptions,
          onChange: () => {},
          field,
        })!.items,
    );
    render(<MenuItems items={items} onSelect={() => {}} />);
    const entry = (name: string) =>
      screen.getByRole("menuitemcheckbox", { name });
    expect(entry("Fertig").querySelector("[data-mark=done]")).not.toBeNull();
    expect(entry("Mara Vogt").textContent).toBe("MVMara Vogt");
  });
});
