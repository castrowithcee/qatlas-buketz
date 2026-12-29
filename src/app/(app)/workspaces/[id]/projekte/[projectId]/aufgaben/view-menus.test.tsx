// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within as inside,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { dateInputOf } from "@/app/_ui/date-test";
import { finderOf, WithPeople } from "@/app/_ui/people-test";
import { FilterChips, ViewMenus } from "@/app/_ui/view-menus";
import {
  DEFAULT_VIEW,
  displayChoices,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "./view-options";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// happy-dom has no popover API. Opening and the top layer are the browser's part.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(() => {
  cleanup();
  changed.mockClear();
  vi.unstubAllGlobals();
});

const source: ViewSource = {
  me: "me",
  statuses: [],
  types: [],
  labels: [],
  sections: [],
  people: [],
  peopleScope: { kind: "search_filter" },
  outside: [{ id: "gone", name: "Person 33" }],
  fields: [],
};

const find = finderOf(
  Array.from({ length: 9 }, (_, n) => ({ id: `p${n}`, name: `Person ${n}` })),
);

const changed = vi.fn();
function Host({ start = DEFAULT_VIEW }: { start?: ViewOptions }) {
  const [options, set] = useState(start);
  const props = {
    choices: displayChoices(source),
    options,
    onChange: (next: ViewOptions) => {
      changed(viewQuery(next));
      set(next);
    },
  };
  return (
    <WithPeople find={find}>
      <ViewMenus {...props} />
      <FilterChips {...props} />
    </WithPeople>
  );
}

const within = (menu: string) => screen.getByRole("button", { name: menu });
const item = (role: string, name: string | RegExp) =>
  screen.getAllByRole(role, { name })[0]!;

describe("the menus of the view", () => {
  it("builds each choice on the one before", () => {
    render(<Host />);
    fireEvent.click(item("menuitemradio", "Tabelle"));
    fireEvent.click(item("menuitemradio", "Deadline"));
    fireEvent.click(item("menuitemradio", "Absteigend"));
    fireEvent.click(item("menuitemcheckbox", "Status"));
    expect(changed).toHaveBeenLastCalledWith(
      "?darstellung=tabelle&sortierung=deadline&richtung=ab&felder=zustaendig&felder=prioritaet&felder=typ&felder=etikett&felder=termin&felder=deadline",
    );
  });

  it("filters by several people, searched on the server, and removes", async () => {
    render(<Host />);
    fireEvent.click(item("menuitem", "Zuständig"));
    const search = screen.getByRole("searchbox", {
      name: "Filter: Zuständig durchsuchen",
    });
    await screen.findByRole("menuitemcheckbox", { name: "Person 4" });
    fireEvent.change(search, { target: { value: "son 3" } });
    // Before the answer, so it waits for the first hit.
    fireEvent.keyDown(search, { key: "Enter" });
    expect(changed).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(changed).toHaveBeenLastCalledWith("?zustaendig=p3"),
    );
    expect(
      screen.queryByRole("menuitemcheckbox", { name: "Person 4" }),
    ).toBeNull();
    // Found by no search, but named in a task.
    expect(item("menuitemcheckbox", "Person 33")).toBeTruthy();
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(
      await screen.findByRole("menuitemcheckbox", { name: "Ich" }),
    );
    expect(changed).toHaveBeenLastCalledWith("?zustaendig=ich&zustaendig=p3");
    expect(within("Filter 1")).toBeTruthy();
    fireEvent.click(within("Filter Zuständig: Person 3, Ich entfernen"));
    expect(changed).toHaveBeenLastCalledWith("");
  });

  it("takes a typed value", () => {
    render(<Host />);
    fireEvent.click(item("menuitem", "Deadline"));
    const input = dateInputOf(screen.getByLabelText("Deadline: eigener Wert"));
    fireEvent.change(input, { target: { value: "2027-02-01" } });
    expect(changed).toHaveBeenLastCalledWith("?deadline=2027-02-01");
    expect(item("menuitemradio", "bis 01.02.2027")).toBeTruthy();
  });

  it("offers for a Gantt chart alone what happens to waiting tasks", () => {
    render(<Host />);
    const weekends = "Wochenenden überspringen";
    expect(
      screen.queryByRole("menuitemcheckbox", { name: weekends }),
    ).toBeNull();
    fireEvent.click(item("menuitemradio", "Gantt"));
    const none = "Nicht verschieben, Konflikte zeigen";
    expect(item("menuitemradio", none).getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.click(item("menuitemcheckbox", weekends));
    fireEvent.click(
      item("menuitemradio", "Immer mit gleichem Abstand verschieben"),
    );
    fireEvent.click(item("menuitemradio", "Status"));
    expect(changed).toHaveBeenLastCalledWith(
      "?darstellung=gantt&gruppe=status&abhaengige=abstand&wochenenden=ohne",
    );
    fireEvent.click(item("menuitemcheckbox", weekends));
    fireEvent.click(item("menuitemradio", none));
    expect(changed).toHaveBeenLastCalledWith(
      "?darstellung=gantt&gruppe=status",
    );
  });

  it("offers on a phone what the headings of the table do", () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }));
    render(<Host start={{ ...DEFAULT_VIEW, presentation: "table" }} />);
    const choose = (menu: string, name: string) =>
      fireEvent.click(
        inside(screen.getByRole("menu", { name: menu })).getByRole("menuitem", {
          name,
        }),
      );
    choose("Anzeige", "Spalte wählen");
    choose("Spalte wählen", "Deadline");
    // It stays open for more than one step.
    choose("Spalte Deadline", "Nach links schieben");
    choose("Spalte Deadline", "Nach links schieben");
    expect(changed.mock.lastCall![0]).toMatch(
      /felder=typ&felder=deadline&felder=etikett&felder=termin$/,
    );
    choose("Spalte Deadline", "Zurück");
    choose("Spalte wählen", "Zurück");
    choose("Anzeige", "Standardspalten");
    expect(changed).toHaveBeenLastCalledWith("?darstellung=tabelle");
  });
});
