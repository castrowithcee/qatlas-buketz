// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import { ChartControls } from "./chart-controls";
import { EntryViews } from "./entry-views";
import { fieldOf } from "./test-table";
import type { EntryField } from "./types";
import { fitted, shownDisplay, type AskedView } from "./view-options";
import { selectOf } from "@/app/_ui/select-test";

const router = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  search: "",
}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(router.search),
}));
beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  router.search = "";
});

const name = fieldOf("text", { id: "name", name: "Name" });
const kind = fieldOf("single_select", { id: "kind", name: "Art" });
const who = fieldOf("person", { id: "who", name: "Einkauf" });
const photo = fieldOf("file", { id: "photo", name: "Etikett" });
const act = vi.fn(async () => ({ ok: true as const, message: "Gespeichert." }));

function show(
  fields: EntryField[],
  presentation: AskedView["presentation"],
  options = {},
) {
  const given = { ...baseViewOptionsSchema.parse({}), ...options };
  const all =
    presentation === "chart" ? fitted(given, fields, presentation) : given;
  render(
    <EntryViews
      path="/t"
      act={act}
      options={shownDisplay({ options: all, presentation }, fields)}
      items={[]}
      unavailable={false}
      canShare
      fields={fields}
      baseId="b"
      people={[]}
      managed={null}
    >
      <ChartControls />
    </EntryViews>,
  );
}
const item = (label: string) =>
  [...document.querySelectorAll<HTMLElement>("[role^=menuitem]")].find(
    (one) => one.textContent === label,
  )!;
const heading = (label: string) =>
  screen.queryByRole("group", { name: label, hidden: true });

it("keeps the choice of entries without an account, and saves it in no view", () => {
  router.search = "ohne-konto=1&eintrag=e";
  show([name, kind], "table");
  const all = screen.getByRole("link", { name: /^Alle Einträge/ });
  expect(all.getAttribute("href")).toBe("/t?ohne-konto=1");
  expect(screen.queryByRole("link", { name: "Verwerfen" })).toBeNull();
  fireEvent.click(heading("Sortieren nach")!.querySelectorAll("button")[1]!);
  expect(router.replace.mock.lastCall![0]).toMatch(
    /\?sortierung=.*&ohne-konto=1&eintrag=e$/,
  );
  fireEvent.click(item("Liste"));
  expect(act.mock.lastCall).toMatchObject([
    { intent: "create", query: expect.not.stringContaining("ohne-konto") },
  ]);
});

describe("the display of a board", () => {
  it("offers the fields for its columns, and an image or none", () => {
    show([name, kind, who, photo], "board", { group: { fieldId: "kind" } });
    expect(heading("Gruppieren nach")).toBeNull();
    expect(heading("Reihenfolge der Spalten")).toBeTruthy();
    expect(heading("Spalten nach")!.textContent).toBe("Spalten nachArtEinkauf");
    expect(item("Kein Bild").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(heading("Bild aus")!.querySelectorAll("button")[1]!);
    expect(router.replace).toHaveBeenLastCalledWith(
      "/t?darstellung=kanban&gruppe=kind&bild=photo",
      { scroll: false },
    );
    fireEvent.click(heading("Spalten nach")!.querySelectorAll("button")[1]!);
    expect(router.replace.mock.lastCall![0]).toContain("gruppe=who");
  });

  it("is saved as a view, and only shown where it lacks a field", () => {
    show([name, kind], "table");
    fireEvent.click(item("Kanban"));
    expect(act).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ intent: "create", presentation: "board" }),
    );
    cleanup();
    act.mockClear();
    show([name], "table");
    fireEvent.click(item("Kanban"));
    expect(act).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(
      "/t?darstellung=kanban",
      { scroll: false },
    );
    cleanup();
    show([name], "board");
    expect(screen.getByRole("link", { name: "Verwerfen" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /speichern/i })).toBeNull();
  });
});

describe("the display of a chart", () => {
  const day = fieldOf("date", { id: "day", name: "Datum" });
  const price = fieldOf("number", { id: "price", name: "Preis" });
  const fields = [name, kind, day, price];
  const select = (label: string) => {
    const control = screen.queryByRole("combobox", { name: label });
    return control && selectOf(control);
  };
  const shown = (label: string) =>
    [...heading("Darstellung")!.querySelectorAll("button")].find(
      ({ textContent }) => textContent === label,
    )!;
  const names = (label: string) =>
    [...select(label)!.options].map(({ text }) => text);
  const choose = (label: string, value: string) => {
    fireEvent.change(select(label)!, { target: { value } });
    return router.replace.mock.lastCall![0];
  };

  it("offers in the menu only what changes it", () => {
    show(fields, "chart");
    expect(shown("Diagramm").getAttribute("aria-checked")).toBe("true");
    for (const label of [
      "Gruppieren nach",
      "Reihenfolge der Gruppen",
      "Felder zeigen",
      "Sortieren nach",
    ]) {
      expect(heading(label), label).toBeNull();
    }
    expect(item("Zusammenfassung")).toBeUndefined();
    cleanup();
    show(fields, "table");
    expect(select("Gruppe")).toBeNull();
    expect(heading("Sortieren nach")).toBeTruthy();
  });

  it("is chosen beside it, and asks only for what its kind has", () => {
    show(fields, "chart");
    // The first field that has few values.
    expect(select("Gruppe")!.value).toBe("kind");
    expect(names("Zusammenfassung")).toEqual([
      "Anzahl",
      "Summe",
      "Durchschnitt",
    ]);
    expect(select("Wert")).toBeNull();
    expect(select("Zeitraum")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Balken" }));
    expect(router.replace).toHaveBeenLastCalledWith(
      "/t?darstellung=diagramm&gruppe=kind&diagramm=balken",
      { scroll: false },
    );
    cleanup();
    show(fields, "chart", {
      chart: {
        kind: "number",
        value: { summary: "sum", fieldId: "price" },
        secondGroup: { fieldId: "kind" },
      },
    });
    for (const label of ["Gruppe", "Zweite Gruppe", "Zeitraum"]) {
      expect(select(label), label).toBeNull();
    }
    expect(names("Wert")).toEqual(["Preis"]);
    // What this kind does not have is there again with another one.
    fireEvent.click(screen.getByRole("radio", { name: "Linie" }));
    expect(router.replace.mock.lastCall![0]).toContain("zweite-gruppe=kind");
  });

  it("takes months for a field with dates, and the first number for a sum", () => {
    show(fields, "chart");
    expect(choose("Zusammenfassung", "sum")).toContain("wert=price%3Asumme");
    cleanup();
    show(fields, "chart");
    expect(choose("Gruppe", "day")).toContain("gruppe=day%3Amonat");
    cleanup();
    show(fields, "chart");
    expect(choose("Zweite Gruppe", "day")).toContain(
      "zweite-gruppe=day%3Amonat",
    );
    cleanup();
    show(fields, "chart", { group: { fieldId: "day", interval: "month" } });
    expect(choose("Zeitraum", "year")).toContain("gruppe=day%3Ajahr");
    expect(choose("Gruppe", "kind")).toContain("gruppe=kind");
  });

  it("keeps what a chart draws in every other presentation", () => {
    show(fields, "chart", {
      chart: { kind: "ring", value: { summary: "sum", fieldId: "price" } },
    });
    fireEvent.click(shown("Tabelle"));
    expect(router.replace.mock.lastCall![0]).toContain("diagramm=ring");
    expect(router.replace.mock.lastCall![0]).toContain("wert=price%3Asumme");
  });

  it("only counts in a table without numbers", () => {
    show([name, kind], "chart");
    expect(names("Zusammenfassung")).toEqual(["Anzahl"]);
  });
});
