// @vitest-environment happy-dom
import {
  act,
  cleanup,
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
import type {
  AppEntry,
  AppFile,
  AppViewSummary,
  OpenAppBlock,
  OpenAppPage,
} from "@/lib/apps";
import type { AppData } from "./data";
import { AppPageBlocks } from "./page";
import {
  dataOf,
  FILLED,
  fields,
  KIND,
  LABEL,
  MAKER,
  NAME,
  ORDERS,
  pageOf,
  PRICE,
  red,
  viewOf,
  white,
  wine,
  WORTH,
} from "./test-app";

/** Blocks that are not in sight, by the id of their place. */
let far: Set<string>;
const observers = new Set<Observer>();
class Observer {
  elements: Element[] = [];
  constructor(readonly tell: (entries: object[]) => void) {
    observers.add(this);
  }
  look() {
    this.tell(
      this.elements.map((element) => ({
        isIntersecting: !far.has(
          element.closest<HTMLElement>("[data-block]")?.dataset.block ?? "",
        ),
      })),
    );
  }
  observe(element: Element) {
    this.elements.push(element);
    this.look();
  }
  disconnect() {
    observers.delete(this);
  }
}
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
});
beforeEach(() => {
  far = new Set();
  vi.stubGlobal("IntersectionObserver", Observer);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (page: OpenAppPage, data: Partial<AppData> = {}) => {
  const all = dataOf(data);
  const shown = (page: OpenAppPage) => (
    <AppPageBlocks page={page} fields={fields} data={all} />
  );
  const { rerender, container } = render(shown(page));
  return { container, again: (page: OpenAppPage) => rerender(shown(page)) };
};
const place = (id: string, y: number, x = 0) => ({ id, x, y, w: 4, h: 2 });
const text = (id: string, y: number, x = 0, more = {}): OpenAppBlock => ({
  ...place(id, y, x),
  type: "text",
  text: id,
  ...more,
});
const found = (...items: AppEntry[]) =>
  vi.fn<AppData["entries"]>(async () => ({ items, next: null }));
const region = (name: string) => screen.findByRole("region", { name });
/** What somebody does who looks at another tab and comes back. */
const comeBack = () =>
  act(async () => void document.dispatchEvent(new Event("visibilitychange")));

describe("a page", () => {
  it("has its blocks row by row, whatever order they are stored in", () => {
    const { container } = show(
      pageOf([text("c", 3), text("b", 0, 4), text("a", 0), text("d", 9)]),
    );
    expect(
      [...container.querySelectorAll<HTMLElement>("[data-block]")].map(
        ({ dataset, style }) => [
          dataset.block,
          style.getPropertyValue("--x"),
          style.getPropertyValue("--y"),
          style.getPropertyValue("--w"),
        ],
      ),
    ).toEqual([
      ["a", "1", "1", "4"],
      ["b", "5", "1", "4"],
      ["c", "1", "4", "4"],
      ["d", "1", "10", "4"],
    ]);
  });

  it("leaves the places of forms and buttons empty without a word", () => {
    const { container } = show(
      pageOf([
        {
          ...place("form", 0),
          type: "form",
          title: "Bestellen",
          background: true,
          fields: [{ fieldId: NAME, name: "Name", type: "text" }],
        },
        { ...place("knopf", 2), type: "button", label: "Los" },
      ]),
    );
    const places = [...container.querySelectorAll("[data-block]")];
    expect(places).toHaveLength(2);
    for (const one of places) expect(one.childNodes).toHaveLength(0);
  });

  it("shows headings, and lines as they were written", () => {
    show(
      pageOf([
        text("Lager", 0, 0, { heading: true }),
        text("Zeile", 1, 0, { text: "Eins\nZwei" }),
      ]),
    );
    expect(screen.getByRole("heading", { name: "Lager" })).toBeTruthy();
    expect(screen.getByText(/Eins/).textContent).toBe("Eins\nZwei");
  });
});

describe("loading", () => {
  it("waits until a block comes near", async () => {
    far.add("aaaaaaaaaaaa");
    const entries = found(wine(1));
    show(pageOf([viewOf("table")]), { entries });
    const view = await region("Knappe Weine");
    expect(view.getAttribute("aria-busy")).toBe("true");
    expect(entries).not.toHaveBeenCalled();
    far.clear();
    act(() => observers.forEach((one) => one.look()));
    expect(await screen.findByText("Wein 1")).toBeTruthy();
    expect(view.getAttribute("aria-busy")).toBe("false");
    expect(entries).toHaveBeenCalledOnce();
  });

  it("goes on behind the last entry, and brings as many when the window is looked at again", async () => {
    const all = Array.from({ length: 120 }, (_, n) => wine(n + 1));
    const entries = vi.fn<AppData["entries"]>(
      async (_id, { limit, cursor = "0" }) => {
        const from = Number(cursor);
        const to = from + limit;
        return {
          items: all.slice(from, to),
          next: to < all.length ? String(to) : null,
        };
      },
    );
    show(pageOf([viewOf("list")]), { entries });
    const more = await screen.findByRole("button", {
      name: "Weitere Einträge zeigen",
    });
    expect(screen.getAllByRole("listitem")).toHaveLength(50);
    fireEvent.click(more);
    await waitFor(() =>
      expect(screen.getAllByRole("listitem")).toHaveLength(100),
    );
    expect(entries).toHaveBeenLastCalledWith(
      "aaaaaaaaaaaa",
      { limit: 50, cursor: "50" },
      expect.anything(),
    );
    all[0] = { ...wine(1), values: { [NAME]: "Neu" } };
    await comeBack();
    expect(await screen.findByText("Neu")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(100);
    expect(entries).toHaveBeenCalledTimes(4);
    fireEvent.click(
      screen.getByRole("button", { name: "Weitere Einträge zeigen" }),
    );
    await waitFor(() =>
      expect(screen.getAllByRole("listitem")).toHaveLength(120),
    );
    expect(screen.queryByRole("button", { name: /Weitere/ })).toBeNull();
  });

  it("does not load once more only because the app was opened anew", async () => {
    const entries = found(wine(1));
    const page = pageOf([
      viewOf("table", { sort: [{ fieldId: PRICE, descending: true }] }),
    ]);
    const { again } = show(page, { entries });
    await screen.findByText("Wein 1");
    again(structuredClone(page));
    await act(async () => {});
    expect(entries).toHaveBeenCalledOnce();
  });

  it("says that the connection failed and tries again, with what was there", async () => {
    let isGone = true;
    const entries = vi.fn<AppData["entries"]>(async () => {
      if (isGone) throw new TypeError("Failed to fetch");
      return { items: [wine(1)], next: null };
    });
    show(pageOf([viewOf("table")]), { entries });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Prüfe deine Verbindung",
    );
    isGone = false;
    fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByText("Wein 1")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    isGone = true;
    await comeBack();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "nicht aktuell",
    );
    expect(screen.getByText("Wein 1")).toBeTruthy();
  });

  it("shows nothing of a block without entries to show, until there are some", async () => {
    let entries: AppEntry[] | null = null;
    const { container } = show(pageOf([viewOf("table")]), {
      entries: async () => entries && { items: entries, next: null },
    });
    await waitFor(() => expect(container.textContent).toBe(""));
    expect(screen.queryByRole("region")).toBeNull();
    entries = [];
    await comeBack();
    expect(await screen.findByText("Keine Einträge.")).toBeTruthy();
  });
});

describe("a view", () => {
  const table = viewOf("table", {
    fields: [NAME, MAKER, PRICE, KIND, WORTH],
    summaries: { [PRICE]: "sum" },
  });
  const wines = [
    wine(1, {
      [MAKER]: "Weingut Sander",
      [PRICE]: 12.5,
      [KIND]: red,
      [WORTH]: 6620,
    }),
    wine(2, { [PRICE]: 0 }),
  ];
  const summary = async () => ({
    count: 2,
    summary: { [PRICE]: 12.5 },
    groups: [],
    moreGroups: false,
  });

  it("is a table with values as they read in the base", async () => {
    show(pageOf([table]), { entries: found(...wines), summary });
    const shown = await screen.findByRole("table", { name: "Knappe Weine" });
    const rows = within(shown)
      .getAllByRole("row")
      .map((row) =>
        [...row.querySelectorAll("th, td")].map(({ textContent }) =>
          textContent!.replace(/\u00a0/g, " "),
        ),
      );
    expect(rows[0]).toEqual(["Name", "Weingut", "Preis", "Art", "Lagerwert"]);
    expect(rows[1]!.slice(1)).toEqual([
      "Weingut Sander",
      "12,50 €",
      "Rot",
      "6.620,00 €",
    ]);
    // An empty value is no 0.
    expect(rows[2]!.slice(1)).toEqual([
      "–Ohne Wert",
      "0,00 €",
      "–Ohne Wert",
      "–Ohne Wert",
    ]);
    expect(await screen.findByText("2 Einträge")).toBeTruthy();
    expect(screen.getByText(/Preis: Summe 12,50/)).toBeTruthy();
  });

  it("opens all values of an entry", async () => {
    show(pageOf([table]), { entries: found(...wines), summary });
    fireEvent.click(await screen.findByRole("button", { name: /^Wein 1/ }));
    const sheet = screen.getByRole("dialog", { name: "Wein 1" });
    expect(
      within(sheet)
        .getAllByRole("term")
        .map(({ textContent }) => textContent),
    ).toEqual(["Weingut", "Preis", "Art", "Lagerwert"]);
    fireEvent.click(within(sheet).getByRole("button", { name: "Schließen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("puts the entries of a group together", async () => {
    const entries = found(
      wine(1, { [KIND]: red }),
      wine(2, { [KIND]: red }),
      wine(3),
    );
    show(
      pageOf([
        viewOf("list", {
          group: { fieldId: KIND, descending: true },
          sort: [
            { fieldId: PRICE, descending: false },
            { fieldId: KIND, descending: false },
          ],
        }),
      ]),
      {
        entries,
        summary: async () => ({
          count: 9,
          summary: {},
          groups: [
            { value: red, count: 8, summary: {} },
            { value: null, count: 1, summary: {} },
          ],
          moreGroups: false,
        }),
      },
    );
    expect(await screen.findByRole("heading", { name: "Rot 8" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Ohne Wert 1" })).toBeTruthy();
    expect(
      within(screen.getByRole("list", { name: "Rot" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(2);
    expect(entries.mock.calls[0]![1].sort).toEqual([
      { fieldId: KIND, descending: true },
      { fieldId: PRICE, descending: false },
    ]);
  });

  it("is a gallery with images from the app alone", async () => {
    const file: AppFile = {
      id: "f1",
      name: "etikett.png",
      contentType: "image/png",
      size: 12,
    };
    const { container } = show(
      pageOf([viewOf("gallery", { fields: [NAME, MAKER], imageField: LABEL })]),
      {
        entries: found(
          wine(1, { [MAKER]: "Sander", [LABEL]: [file] }),
          wine(2, { [LABEL]: [{ ...file, contentType: "application/pdf" }] }),
        ),
      },
    );
    const cards = await screen.findAllByRole("button");
    expect(cards.map(({ textContent }) => textContent)).toEqual([
      "Wein 1Weingut: Sander",
      "Wein 2",
    ]);
    expect(
      [...container.querySelectorAll("img")].map((one) =>
        one.getAttribute("src"),
      ),
    ).toEqual([
      "/datei/aaaaaaaaaaaa/wine-1/f1?disposition=inline&purpose=thumbnail#v12",
    ]);
  });

  it("is a board that loads each column by itself", async () => {
    const entries = vi.fn<AppData["entries"]>(async (_id, { filter }) => {
      const [condition] = filter!.conditions;
      const [value] = "values" in condition! ? condition.values : [];
      return {
        items: value === "red" ? [wine(1, { [MAKER]: "Sander" })] : [wine(2)],
        next: null,
      };
    });
    show(
      pageOf([
        viewOf("board", {
          fields: [NAME, MAKER],
          group: { fieldId: KIND },
          summaries: { [PRICE]: "sum" },
        }),
      ]),
      {
        entries,
        summary: async (): Promise<AppViewSummary> => ({
          count: 2,
          summary: {},
          groups: [
            { value: red, count: 1, summary: { [PRICE]: 5 } },
            { value: white, count: 0, summary: {} },
            { value: null, count: 1, summary: {} },
          ],
          moreGroups: false,
        }),
      },
    );
    const lane = await screen.findByRole("region", { name: "Rot 1" });
    expect(await within(lane).findByText("Wein 1")).toBeTruthy();
    expect(lane.textContent).toMatch(/Preis: Summe 5,00/);
    expect(screen.getByRole("region", { name: "Weiß 0" })).toBeTruthy();
    expect(
      await within(
        screen.getByRole("region", { name: "Ohne Art 1" }),
      ).findByText("Wein 2"),
    ).toBeTruthy();
    expect(entries.mock.calls.map(([, { filter }]) => filter)).toContainEqual({
      match: "all",
      conditions: [{ fieldId: KIND, comparison: "eq", values: [null] }],
    });
  });

  it("is a single number without the name of its table", async () => {
    show(
      pageOf([
        viewOf("chart", {
          fields: [],
          chart: { kind: "number", value: { summary: "sum", fieldId: WORTH } },
        }),
        viewOf(
          "chart",
          {
            fields: [],
            chart: { kind: "number", value: { summary: "count" } },
          },
          { id: "bbbbbbbbbbbb", y: 4, name: "Offene Bestellungen" },
        ),
      ]),
      {
        chart: async (id) => ({
          count: 9,
          amount: id === "bbbbbbbbbbbb" ? 9 : 6620,
          groups: [],
          secondGroups: [],
        }),
      },
    );
    const worth = await region("Knappe Weine");
    await within(worth).findByText(/6\.620,00/);
    expect(worth.textContent).toContain("Lagerwert aus 9 Einträgen");
    const open = await region("Offene Bestellungen");
    await within(open).findByText("9");
    expect(open.textContent).toBe("Offene Bestellungen9Einträge");
  });

  it("is a chart, also by links of which only the name is known", async () => {
    show(
      pageOf([
        viewOf("chart", {
          fields: [],
          group: { fieldId: ORDERS },
          chart: { kind: "bar", value: { summary: "count" } },
        }),
      ]),
      {
        chart: async () => ({
          count: 7,
          amount: 7,
          groups: [
            { value: { name: "Hotel" }, count: 4, amount: 4 },
            { value: { name: "Hotel" }, count: 2, amount: 2 },
            { value: null, count: 1, amount: 1 },
          ],
          secondGroups: [],
        }),
      },
    );
    const view = await region("Knappe Weine");
    const rows = (await within(view).findByRole("table", { hidden: true }))
      .textContent;
    expect(rows).toMatch(/Hotel4.*Hotel2.*Ohne Angabe1/);
  });
});

describe("a page of kind list", () => {
  const list = pageOf(
    [
      { ...place("name", 0), type: "field", fieldId: NAME, large: true },
      { ...place("bild", 0, 4), type: "field", fieldId: LABEL },
      { ...place("datum", 2), type: "field", fieldId: FILLED },
      { ...place("preis", 4), type: "field", fieldId: PRICE },
      { ...place("bestellt", 6), type: "linked", fieldId: ORDERS },
    ],
    { kind: "list" },
  );

  it("shows the values of an entry, whatever they are", async () => {
    const entries = found(wine(1));
    show(list, {
      entries,
      entry: async () =>
        wine(1, {
          [FILLED]: "2026-08-14",
          [LABEL]: [
            {
              id: "f1",
              name: "etikett.png",
              contentType: "image/png",
              size: 12,
            },
          ],
          [ORDERS]: ["B-1039", "B-1043"],
        }),
    });
    const values = await screen.findAllByRole("definition");
    expect(values.map(({ textContent }) => textContent)).toEqual([
      "Wein 1",
      "14.08.2026",
      "–Ohne Wert",
    ]);
    expect(
      screen
        .getByRole("img", { name: "Etikett: etikett.png" })
        .getAttribute("src"),
    ).toBe("/datei/null/wine-1/f1?disposition=inline&purpose=thumbnail#v12");
    expect(
      within(screen.getByRole("list", { name: "Bestellungen" }))
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual(["B-1039", "B-1043"]);
    expect(entries).toHaveBeenCalledWith(null, { limit: 1 }, expect.anything());
  });

  it("says so without any entry", async () => {
    show(list, { entries: found() });
    expect(await screen.findByText("Noch keine Einträge")).toBeTruthy();
    expect(screen.queryByRole("definition")).toBeNull();
  });
});
