// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BaseFilter } from "@/lib/bases/entry-filter";
import { conditionText, filterText, type ConditionField } from "./conditions";
import type { DisplayChoices, DisplayOptions } from "./display-options";
import { ViewBar } from "./view-bar";
import { FilterChips, ViewMenus } from "./view-menus";
import { finderOf, WithPeople } from "./people-test";
import { selectOf } from "@/app/_ui/select-test";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const field = (
  id: string,
  kind: ConditionField["kind"],
  comparisons: ConditionField["comparisons"],
  options: ConditionField["options"] = [],
): ConditionField => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  icon: "text",
  kind,
  comparisons: [...comparisons, "empty", "filled"],
  options,
});
const fields = [
  field("titel", "text", ["contains", "eq", "ne"]),
  field("preis", "number", ["eq", "gte", "lte"]),
  field(
    "art",
    "choice",
    ["eq", "ne"],
    [
      { value: "a", name: "Rot" },
      { value: "b", name: "Blau" },
    ],
  ),
];
const named = fields.map(({ id, name }) => ({ id, name }));
const choices: DisplayChoices = {
  presentations: ["table", "list"],
  filters: [],
  conditions: fields,
  groups: [{ id: "keine", name: "Keine" }, ...named],
  periods: ["titel"],
  sorts: [{ id: "eigene", name: "Eigene Reihenfolge" }, ...named],
  maxSorts: 2,
  defaultSort: "eigene",
  nameColumn: named[0]!,
  columns: named.slice(1),
  defaultColumns: ["preis", "art"],
  lanes: [],
  summaries: { titel: ["count"], preis: ["count", "sum"], art: ["count"] },
};
const NONE: DisplayOptions = {
  group: "keine",
  sort: "eigene",
  descending: false,
  thenBy: [],
  columns: "",
  filters: {},
  conditions: { match: "all", conditions: [] },
  fields: null,
  summaries: {},
};
const latest: { options: DisplayOptions } = { options: NONE };
const set = () => latest.options.conditions!;

const read = (address: string): DisplayOptions => {
  latest.options = JSON.parse(decodeURIComponent(address.slice(1)));
  return latest.options;
};

/** The bar as a page has it, whose address holds what was chosen last. */
function Host({
  start = NONE,
  more = [],
}: {
  start?: DisplayOptions;
  more?: ConditionField[];
}) {
  const [options, setOptions] = useState(start);
  router.replace.mockImplementation((address: string) =>
    setOptions(read(address)),
  );
  return (
    <ViewBar
      path=""
      act={vi.fn()}
      choices={{ ...choices, conditions: [...fields, ...more] }}
      query={(all) => `?${encodeURIComponent(JSON.stringify(all))}`}
      options={options}
      items={[]}
      unavailable={false}
      canShare={false}
      fixed={[{ name: "Alle", href: "", presentation: "table" }]}
      words={{ share: "", shared: "", kept: "" }}
    />
  );
}
const start = (filter: BaseFilter) =>
  render(<Host start={{ ...NONE, conditions: filter }} />);
const menu = (name: string) =>
  within(screen.getAllByRole("menu", { name, hidden: true })[0]!);
const choose = (of: string, name: string | RegExp) =>
  fireEvent.click(menu(of).getAllByText(name)[0]!);
const close = (name: string) => {
  const popover = screen
    .getAllByLabelText(name)
    .find((element) => element.hasAttribute("popover"))!;
  fireEvent(
    popover,
    Object.assign(new Event("toggle"), { newState: "closed" }),
  );
};
const when = (fieldId: string, comparison: string, ...values: unknown[]) =>
  ({ fieldId, comparison, values }) as never;

describe("a condition", () => {
  it("is made of a field, a comparison and a typed value", () => {
    render(<Host />);
    choose("Filter", "Preis");
    choose("Filter: Preis", "bis");
    // Without a value it does not hold yet.
    expect(router.replace).not.toHaveBeenCalled();
    const input = screen.getAllByLabelText("Preis: eigener Wert")[0]!;
    fireEvent.change(input, { target: { value: "11" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(set().conditions).toEqual([when("preis", "lte", 11)]);
    // The same one, not another.
    choose("Filter: Preis", "ab");
    expect(set().conditions).toEqual([when("preis", "gte", 11)]);
    choose("Filter: Preis", "ist nicht leer");
    expect(set().conditions).toEqual([when("preis", "ne", null)]);
    close("Filter: Preis");
    choose("Filter", "Art");
    choose("Filter: Art", "Blau");
    choose("Filter: Art", "Rot");
    expect(set().conditions[1]).toEqual(when("art", "eq", "b", "a"));
  });

  it("stands as a chip that changes and removes it", () => {
    start({
      match: "all",
      conditions: [when("art", "eq", "a"), when("preis", "lte", 11.5)],
    });
    expect(
      screen.getByRole("button", { name: "Filter Preis: bis 11,5 entfernen" }),
    ).toBeTruthy();
    // The last value goes when the menu is left without another one.
    choose("Filter: Art", "Rot");
    choose("Filter: Art", "Blau");
    expect(set().conditions[0]).toEqual(when("art", "eq", "b"));
    choose("Filter: Art", "Blau");
    expect(set().conditions).toHaveLength(2);
    close("Filter: Art");
    expect(set().conditions).toEqual([when("preis", "lte", 11.5)]);
    const remove = screen.getByRole("button", {
      name: "Filter Preis: bis 11,5 entfernen",
    });
    remove.focus();
    fireEvent.click(remove);
    expect(set().conditions).toEqual([]);
    // The focus has somewhere to be.
    expect(document.activeElement!.textContent).toBe("Filter");
  });

  it("finds people by typing, and names them before the page does", async () => {
    const who: ConditionField = {
      ...field(
        "wer",
        "choice",
        ["eq", "ne"],
        [
          { value: "ich", name: "Ich" },
          { value: "a", name: "Anna" },
        ],
      ),
      people: { scope: { kind: "search_filter" } },
    };
    const people = [
      { id: "a", name: "Anna" },
      { id: "z", name: "Zoe Lang" },
    ];
    render(
      <WithPeople find={finderOf(people)}>
        <Host more={[who]} />
      </WithPeople>,
    );
    const popover = screen
      .getAllByLabelText("Filter")
      .find((element) => element.hasAttribute("popover"))!;
    fireEvent(
      popover,
      Object.assign(new Event("toggle"), { newState: "open" }),
    );
    choose("Filter", "Wer");
    const search = () =>
      screen.getByRole("searchbox", { name: "Filter: Wer durchsuchen" });
    const values = () =>
      menu("Filter: Wer")
        .getAllByRole("menuitemcheckbox", { hidden: true })
        .map((item) => item.textContent);
    await waitFor(() =>
      expect(values()).toEqual(["Ich", "AAnna", "ZLZoe Lang"]),
    );
    fireEvent.change(search(), { target: { value: "zo" } });
    // Enter waits for the answer, and takes the person and not a comparison.
    fireEvent.keyDown(search(), { key: "Enter" });
    await waitFor(() =>
      expect(set().conditions).toEqual([when("wer", "eq", "z")]),
    );
    expect(values()).toEqual(["ZLZoe Lang"]);
    expect(
      screen.getByRole("button", { name: "Filter Wer: Zoe Lang entfernen" }),
    ).toBeTruthy();
  });

  it("reads as words", () => {
    const text = (...condition: Parameters<typeof when>) =>
      conditionText(
        fields.find(({ id }) => id === condition[0])!,
        when(...condition),
      );
    expect(text("art", "eq", "a", null)).toBe("Rot, leer");
    expect(text("art", "ne", "gone")).toBe("ist nicht Unbekannt");
    expect(text("titel", "contains", "a")).toBe("enthält a");
    expect(text("titel", "eq", null)).toBe("ist leer");
    expect(
      filterText(fields, {
        match: "all",
        conditions: [
          when("titel", "contains", "a"),
          {
            match: "any",
            conditions: [when("art", "eq", "a"), when("preis", "lte", 11)],
          },
        ],
      }),
    ).toBe("Titel enthält a und (Art Rot oder Preis bis 11)");
  });
});

describe("several conditions", () => {
  it("are connected by „und“ or „oder“, all in the same way", () => {
    start({
      match: "all",
      conditions: [
        when("art", "eq", "a"),
        when("preis", "lte", 1),
        when("titel", "eq", "x"),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "und" }));
    expect(set().match).toBe("any");
    expect(screen.getByRole("button", { name: "oder" })).toBeTruthy();
    expect(screen.getAllByText("oder")).toHaveLength(2);
  });

  it("form groups in a sheet, which ends a group with its last condition", () => {
    start({ match: "all", conditions: [when("art", "eq", "a")] });
    choose("Filter", "Bedingungen mit „und“ und „oder“");
    const sheet = within(
      screen.getByRole("dialog", { name: "Bedingungen verbinden" }),
    );
    fireEvent.click(sheet.getByRole("button", { name: "Gruppe" }));
    const group = within(sheet.getByRole("region", { name: "Gruppe 1" }));
    const inGroup = (name: string, item: string) =>
      fireEvent.click(
        within(
          group.getAllByRole("menu", { name, hidden: true }).at(-1)!,
        ).getAllByText(item)[0]!,
      );
    inGroup("Bedingung hinzufügen", "Preis");
    inGroup("Filter: Preis", "ist leer");
    // A new group joins the other way, or it would change nothing.
    expect(set().conditions[1]).toEqual({
      match: "any",
      conditions: [when("preis", "eq", null)],
    });
    fireEvent.change(selectOf(group.getByLabelText("Gruppe 1")), {
      target: { value: "all" },
    });
    expect(set().conditions[1]).toMatchObject({ match: "all" });
    fireEvent.click(
      group.getByRole("button", { name: "Filter Preis: ist leer entfernen" }),
    );
    expect(set().conditions).toEqual([when("art", "eq", "a")]);
  });
});

describe("sorting and display", () => {
  const changed = vi.fn();
  function Menus({ start = NONE }: { start?: DisplayOptions }) {
    const [options, setOptions] = useState(start);
    const props = {
      choices,
      options,
      onNest: () => {},
      onChange: (next: DisplayOptions) => {
        changed(next);
        setOptions(next);
      },
    };
    return (
      <>
        <ViewMenus {...props} />
        <FilterChips {...props} />
      </>
    );
  }
  const last = () => changed.mock.lastCall![0] as DisplayOptions;

  it("goes by several fields in an order that can be changed", () => {
    render(<Menus />);
    choose("Sortieren", "Preis");
    choose("Sortieren", "Art");
    expect(last()).toMatchObject({
      sort: "preis",
      thenBy: [{ id: "art", descending: false }],
    });
    // No more than the page takes.
    const third = menu("Sortieren").getByText("Titel").closest("button")!;
    expect(third.disabled).toBe(true);
    choose("Sortieren", /^2\. Art/);
    choose("Sortieren nach Art", "Absteigend");
    choose("Sortieren nach Art", "Früher sortieren");
    expect(last()).toMatchObject({
      sort: "art",
      descending: true,
      thenBy: [{ id: "preis", descending: false }],
    });
    choose("Sortieren nach Art", "Nicht mehr danach sortieren");
    expect(last()).toMatchObject({ sort: "preis", thenBy: [] });
    choose("Sortieren", "Eigene Reihenfolge");
    expect(last()).toMatchObject({ sort: "eigene", thenBy: [] });
  });

  it("offers periods for a date alone, and summaries by field", () => {
    render(<Menus />);
    const display = () => menu("Anzeige");
    fireEvent.click(display().getAllByText("Art")[0]!);
    expect(last().group).toBe("art");
    expect(display().queryByText("Monat")).toBeNull();
    fireEvent.click(display().getAllByText("Titel")[0]!);
    fireEvent.click(display().getByText("Monat"));
    expect(last()).toMatchObject({ group: "titel", interval: "month" });
    fireEvent.click(display().getByText("Zusammenfassung"));
    choose("Zusammenfassung", "Preis");
    choose("Zusammenfassung von Preis", "Summe");
    expect(last().summaries).toEqual({ preis: "sum" });
    choose("Zusammenfassung von Preis", "Zurück");
    expect(menu("Zusammenfassung").getByText("Preis: Summe")).toBeTruthy();
  });

  it("shows and orders the fields of a list, which has no headings", () => {
    render(<Menus start={{ ...NONE, presentation: "list" }} />);
    choose("Anzeige", "Felder ordnen");
    choose("Felder ordnen", "Art");
    choose("Spalte Art", "Nach links schieben");
    expect(last().fields).toEqual(["art", "preis"]);
    choose("Spalte Art", "Ausblenden");
    expect(last().fields).toEqual(["preis"]);
  });
});
