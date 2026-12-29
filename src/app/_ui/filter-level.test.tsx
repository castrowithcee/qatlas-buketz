// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { DisplayChoices, DisplayOptions } from "./display-options";
import { useFilterLevel } from "./filter-level";
import { MenuItems } from "./menu";
import { finderOf, WithPeople } from "./people-test";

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
          people: { scope: { kind: "search_filter" } },
          options: [{ id: "p", name: "Mara Vogt" }],
        },
      ],
    } as unknown as DisplayChoices;
    function Level({ field }: { field: string }) {
      const level = useFilterLevel({
        choices,
        options: {
          filters: { zustaendig: ["p"] },
        } as unknown as DisplayOptions,
        onChange: () => {},
        field,
      })!;
      return <MenuItems items={level.items} onSelect={() => {}} />;
    }
    render(
      <WithPeople find={finderOf([])}>
        <Level field="status" />
        <Level field="zustaendig" />
      </WithPeople>,
    );
    const entry = (name: string) =>
      screen.getByRole("menuitemcheckbox", { name });
    expect(entry("Fertig").querySelector("[data-mark=done]")).not.toBeNull();
    expect(entry("Mara Vogt").textContent).toBe("MVMara Vogt");
  });
});
