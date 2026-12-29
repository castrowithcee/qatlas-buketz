// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dateInputOf } from "../date-test";
import { EMPTY_STATE, type LogState } from "./address";
import { Log, type LogRow } from "./log";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

// happy-dom has no popovers.
HTMLElement.prototype.hidePopover = () => {};

afterEach(() => {
  cleanup();
  replace.mockClear();
});

// Filters, rows and words that the log of the instance does not have.
const row = (id: string, at: string): LogRow => ({
  id,
  at,
  avatar: { kind: "agent", name: "Nachtlauf" },
  who: "Agent „Nachtlauf“",
  what: `hat Seite ${id} verschoben`,
  cells: ["Website", "API"],
  details: [{ label: "Ort", before: "Alt", after: "Neu" }],
  actions: <button type="button">Zurückholen</button>,
});

function show(
  state: Partial<LogState> = {},
  rows = [row("2", "2027-03-31T22:30:00Z"), row("1", "2027-03-31T21:30:00Z")],
  load = vi.fn(async () => null),
  next: string | null = null,
) {
  render(
    <Log
      path="/protokoll"
      state={{ ...EMPTY_STATE, ...state }}
      filters={[
        {
          id: "kanal",
          name: "Kanal",
          icon: "filter",
          options: [
            { id: "app", name: "In der App" },
            { id: "api", name: "Über die API" },
          ],
        },
      ]}
      columns={["Ort", "Kanal"]}
      first={{ items: rows, next }}
      total={rows.length}
      load={load}
      now="2027-03-31T22:45:00Z"
      timeZone="Europe/Berlin"
      texts={{
        search: "Verlauf durchsuchen",
        one: "Schritt",
        many: "Schritte",
        empty: { title: "Leer", text: "Noch nichts." },
        nothing: { title: "Nichts dabei", text: "Anders suchen." },
        older: "Mehr laden",
      }}
    />,
  );
}

describe("Log", () => {
  it("shows other rows under the days of the time zone", () => {
    show();
    expect(screen.getByRole("status").textContent).toBe("2 Schritte");
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["Heute", "Gestern"]);
    expect(screen.getAllByText("Website")).toHaveLength(2);
  });

  it("opens a row with a button that says so", () => {
    show();
    const button = screen.getByRole("button", { name: /Seite 2 verschoben/ });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    // A native button, so Enter and Space open it.
    expect(button.tagName).toBe("BUTTON");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const panel = document.getElementById(
      button.getAttribute("aria-controls")!,
    )!;
    expect(panel.textContent).toContain("01.04.2027, 00:30");
    expect(panel.querySelector("del")!.textContent).toBe("Vorher: Alt");
    expect(panel.querySelector("ins")!.textContent).toBe("Nachher: Neu");
    expect(screen.getByRole("button", { name: "Zurückholen" })).toBeTruthy();
  });

  it("puts choices and typing into the address", () => {
    show();
    fireEvent.click(
      screen.getByRole("menuitemcheckbox", {
        name: "Über die API",
        hidden: true,
      }),
    );
    expect(replace).toHaveBeenLastCalledWith("/protokoll?kanal=api", {
      scroll: false,
    });
    const search = screen.getByRole("searchbox", {
      name: "Verlauf durchsuchen",
    });
    fireEvent.change(search, { target: { value: "seite" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(replace.mock.lastCall![0]).toContain("suche=seite");
  });

  it("takes days from a sheet", () => {
    show();
    fireEvent.click(
      screen.getByRole("menuitemradio", { name: "Von bis …", hidden: true }),
    );
    fireEvent.change(dateInputOf(screen.getByLabelText("Von")), {
      target: { value: "2027-01-01" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Übernehmen" }));
    expect(replace).toHaveBeenLastCalledWith("/protokoll?von=2027-01-01", {
      scroll: false,
    });
  });

  it("offers to take the filters off when nothing fits", () => {
    show({ filters: { kanal: ["api"] } }, []);
    expect(screen.getByRole("heading", { name: "Nichts dabei" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Filter entfernen" }));
    expect(replace).toHaveBeenLastCalledWith("/protokoll", { scroll: false });
  });

  it("says so when there is nothing at all", () => {
    show({}, []);
    expect(screen.getByRole("heading", { name: "Leer" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Zurücksetzen" })).toBeNull();
  });

  it("loads older rows", async () => {
    const load = vi.fn(async () => ({
      items: [row("0", "2027-01-01T10:00:00Z")],
      next: null,
    }));
    show({}, [row("1", "2027-03-31T10:00:00Z")], load as never, "1");
    fireEvent.click(screen.getByRole("button", { name: "Mehr laden" }));
    expect(await screen.findByText(/Seite 0 verschoben/)).toBeTruthy();
    expect(load).toHaveBeenCalledWith("1");
    expect(screen.queryByRole("button", { name: "Mehr laden" })).toBeNull();
  });
});
