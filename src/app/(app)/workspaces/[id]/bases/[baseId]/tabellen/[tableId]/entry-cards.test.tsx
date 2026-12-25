// @vitest-environment happy-dom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { BaseEntryFile } from "@/lib/bases/entry";
import { resetAddress } from "./test-address";
import {
  answerFetch,
  entryOf,
  fieldOf,
  held,
  resetHeld,
  table,
} from "./test-table";

const server = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("../../../entry-actions", () => ({
  saveEntryValueAction: vi.fn(),
  createEntryAction: server.create,
}));
vi.mock("next/navigation", () => import("./test-address"));
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges: () => ({ refreshed() {}, stop() {} }),
}));
configure({ asyncUtilTimeout: 10_000 });

// happy-dom lays nothing out: here four cards stand side by side, a row is 200 pixels high and a heading
// 40, and 600 pixels are in sight.
const ROW = 200;
const HEADING = 40;
const layout = { height: 0, top: 0 };
beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
beforeEach(() => {
  resetHeld();
  resetAddress();
  layout.top = 0;
  vi.stubGlobal("fetch", answerFetch);
  const style = window.getComputedStyle.bind(window);
  vi.stubGlobal("getComputedStyle", (element: Element) =>
    element.matches("ul[aria-label=Einträge]")
      ? {
          gridTemplateColumns: "180px 180px 180px 180px",
          getPropertyValue: () => "",
        }
      : style(element),
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const [top, height] = this.matches("ul[aria-label=Einträge]")
        ? [-layout.top, layout.height]
        : this.matches("[data-card]")
          ? [0, ROW]
          : this.matches("[data-line]")
            ? [0, HEADING]
            : [0, this.matches("div:has(> ul)") ? 600 : 0];
      return {
        top,
        height,
        bottom: top + height,
        left: 0,
        right: 0,
      } as DOMRect;
    },
  );
});
afterEach(() => {
  cleanup();
  server.create.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const fileOf = (
  name: string,
  more: Partial<BaseEntryFile> = {},
): BaseEntryFile => ({
  id: name,
  name,
  contentType: "image/png",
  size: 2048,
  version: 1,
  scanStatus: "clean",
  ...more,
});
const number = fieldOf("number");
const photo = fieldOf("file", { id: "photo" });
const many = (count: number) =>
  Array.from({ length: count }, (_, n) => entryOf(`e${n}`, { number: n }));
const card = (id: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-cell]")].find(
    (one) => one.dataset.cell === id,
  );
const lines = () =>
  [...document.querySelectorAll<HTMLElement>("[data-line]")].map((one) =>
    Number(one.dataset.line),
  );
async function scrollTo(top: number) {
  layout.top = top;
  await act(async () => {
    window.dispatchEvent(new Event("scroll"));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
}
/** Until the columns are known, and what is in sight with them. */
async function open(
  others: Parameters<typeof table>[0],
  entries: Parameters<typeof table>[1],
  more: Parameters<typeof table>[2] = {},
) {
  const view = render(
    table(others, entries, { presentation: "gallery", ...more }),
  );
  await scrollTo(0);
  await scrollTo(0);
  return view;
}
const press = (key: string, more: object = {}) =>
  fireEvent.keyDown(document.activeElement!, { key, ...more });
/** The rows that are left out, by kind. */
const rooms = () =>
  [...document.querySelectorAll<HTMLElement>("li[role=none]")].map((room) =>
    /calc\((\d+) \* var\(--line\) \+ (\d+) \* /
      .exec(room.getAttribute("style")!)!
      .slice(1)
      .map(Number),
  );

describe("a gallery of 5,000 entries", () => {
  it("holds the cards in sight alone, with the room of all others", async () => {
    layout.height = 1_250 * ROW;
    await open([number], many(5_000));
    const list = screen.getByRole("list", { name: "Einträge" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(lines().length).toBeLessThanOrEqual(24);
    const first = within(list).getAllByRole("listitem")[0]!;
    expect(first.getAttribute("aria-posinset")).toBe("1");
    expect(first.getAttribute("aria-setsize")).toBe("5000");
    expect(held.asked).toEqual([]);

    await scrollTo(1_000 * ROW);
    expect(lines()).toEqual(Array.from({ length: 32 }, (_, n) => 3_992 + n));
    expect(rooms()).toEqual([
      [0, 998],
      [0, 244],
    ]);
    expect(screen.getAllByText("Eintrag wird geladen")).toHaveLength(32);
    await waitFor(() => expect(card("e4000:name")).toBeTruthy());
    expect(held.asked).toHaveLength(1);
  });

  it("is gone through with the arrows in both directions", async () => {
    layout.height = 1_250 * ROW;
    await open([number], many(5_000));
    expect(document.querySelectorAll('[data-cell][tabindex="0"]')).toHaveLength(
      1,
    );
    act(() => card("e1:name")!.focus());
    press("ArrowDown");
    expect(document.activeElement).toBe(card("e5:name"));
    press("ArrowRight");
    expect(document.activeElement).toBe(card("e6:name"));
    press("ArrowUp");
    press("ArrowLeft");
    expect(document.activeElement).toBe(card("e1:name"));
    press("End");
    expect(document.activeElement).toBe(card("e3:name"));
    // Out of sight a card stands beside those of its row.
    press("End", { ctrlKey: true });
    expect(document.activeElement!.closest("li")!.dataset.line).toBe("4999");
    expect(lines().slice(-4)).toEqual([4_996, 4_997, 4_998, 4_999]);
  });
});

describe("a card", () => {
  beforeEach(() => {
    layout.height = ROW;
  });

  it("has the image, the name and the fields of the view, and opens the entry", async () => {
    const place = fieldOf("text", { id: "place", name: "Ort" });
    const done = fieldOf("checkbox", { id: "done", name: "Fertig" });
    await open(
      [photo, number, place, done],
      [
        entryOf(
          "e",
          { number: 5, place: "Keller", done: true },
          {
            files: {
              photo: { files: [fileOf("a")], hidden: 0, unavailable: 0 },
            },
          },
        ),
        entryOf("f", { number: 6 }),
      ],
      { options: { fields: ["done", "photo", "place"] } },
    );
    const own = card("e:name")!;
    expect(own.textContent).toBe("Titel eFertig: JaOrt: Keller");
    expect(own.querySelector("img")!.getAttribute("src")).toContain("/a/");
    expect(own.querySelector("img")!.getAttribute("loading")).toBe("lazy");
    expect(
      screen
        .getByRole("list", { name: "Einträge" })
        .style.getPropertyValue("--facts"),
    ).toBe("2");
    fireEvent.click(own);
    const sheet = screen.getByRole("dialog", { name: "Titel e" });
    fireEvent.click(within(sheet).getByRole("button", { name: /^Nächster/ }));
    expect(await screen.findByRole("dialog", { name: "Titel f" })).toBeTruthy();
  });

  it.each<[string, Partial<BaseEntryFile>[], string | null]>([
    ["no file", [], null],
    ["one that is being checked", [{ scanStatus: "pending" }], null],
    ["a blocked one", [{ scanStatus: "blocked" }], null],
    ["a PDF", [{ contentType: "application/pdf" }], null],
    ["an image behind a PDF", [{ contentType: "application/pdf" }, {}], "f1"],
  ])("shows %s", async (_case, files, shown) => {
    await open(
      [photo],
      [
        entryOf(
          "e",
          {},
          {
            files: {
              photo: {
                files: files.map((more, n) => fileOf(`f${n}`, more)),
                hidden: 2,
                unavailable: 1,
              },
            },
          },
        ),
      ],
    );
    const own = card("e:name")!;
    // Neither the names nor what is hidden.
    expect(own.textContent).toBe("Titel e");
    const image = own.querySelector("img");
    if (shown === null) return expect(image).toBeNull();
    expect(image!.getAttribute("src")).toContain(`/${shown}/`);
    fireEvent.error(image!);
    expect(own.querySelector("img")).toBeNull();
  });

  it("can be chosen with others, from the keyboard as well", async () => {
    layout.height = 2 * ROW;
    await open([number], many(8));
    act(() => card("e1:name")!.focus());
    press("ArrowDown", { shiftKey: true });
    const bar = await screen.findByRole("group", { name: "Auswahl" });
    await waitFor(() => expect(bar.textContent).toContain("5 ausgewählt"));
    const sign = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "„Titel e5“ auswählen",
    });
    expect(sign.checked).toBe(true);
    // The one stop for Tab beside the card with the focus.
    expect(sign.tabIndex).toBe(0);
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "„Titel e4“ auswählen",
      }).tabIndex,
    ).toBe(-1);
    act(() => sign.focus());
    fireEvent.click(sign);
    expect(bar.textContent).toContain("4 ausgewählt");
    expect(document.activeElement).toBe(sign);
    press("Enter");
    expect(bar.contains(document.activeElement)).toBe(true);
  });

  it("offers a reader neither a sign nor a new entry", async () => {
    await open([number], many(2), { canEdit: false });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Eintrag" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Aktionen für Titel e0" }),
    ).toBeTruthy();
  });
});

it("has the cards of a group below its heading, and a new one with its value", async () => {
  const kind = fieldOf("single_select", { id: "kind", name: "Art" });
  held.groups = [
    { value: "a", count: 0 },
    { value: "b", count: 0 },
  ];
  held.within = (entry, value) => entry.values.kind === value;
  layout.height = 2 * HEADING + 2 * ROW;
  await open(
    [kind],
    ["a", "a", "b"].map((kind, n) => entryOf(`e${n}`, { kind })),
    { options: { group: { fieldId: "kind" } } },
  );
  act(() => card('e1:name "a"')!.focus());
  press("ArrowDown");
  const heading = screen.getByRole("button", { name: /^B\s?1$/ });
  expect(document.activeElement).toBe(heading);
  press("ArrowDown");
  expect(document.activeElement).toBe(card('e2:name "b"'));
  fireEvent.click(heading);
  expect(card('e2:name "b"')).toBeUndefined();
  fireEvent.click(
    screen.getByRole("button", { name: "Eintrag in „A“ anlegen" }),
  );
  expect(
    screen.getByRole("dialog", { name: "Neuer Eintrag" }).textContent,
  ).toContain("Aus der Ansicht übernommen: Art: A");
});
