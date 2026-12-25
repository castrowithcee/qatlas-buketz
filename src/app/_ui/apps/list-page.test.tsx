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
import { useState } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { useEntryAddress } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/use-entry-address";
import {
  goTo,
  past,
  resetAddress,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/test-address";
import type { AppEntry, OpenAppBlock } from "@/lib/apps";
import type { AppData } from "./data";
import { AppPageBlocks } from "./page";
import {
  dataOf,
  FILLED,
  fields,
  LABEL,
  MAKER,
  NAME,
  ORDERS,
  pageOf,
  PRICE,
  viewOf,
  wine,
} from "./test-app";

vi.mock(
  "next/navigation",
  () =>
    import("@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/test-address"),
);

/** What is hidden, as on a phone, by what it holds. */
let isPhone: boolean;
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
});
beforeEach(() => {
  isPhone = false;
  resetAddress();
  class Observer {
    constructor(readonly tell: (entries: object[]) => void) {}
    observe(element: Element) {
      this.tell([{ isIntersecting: !isHidden(element) }]);
    }
    disconnect() {}
  }
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.stubGlobal("scrollBy", vi.fn());
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (
    this: Element,
  ) {
    return (isHidden(this) ? [] : [{}]) as unknown as DOMRectList;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const isHidden = (element: Element) =>
  isPhone &&
  [element, ...parentsOf(element)].some((one) =>
    /(^| )hidden( |$)/.test(one.className),
  );
const parentsOf = (element: Element): Element[] =>
  element.parentElement
    ? [element.parentElement, ...parentsOf(element.parentElement)]
    : [];

const place = (id: string, y: number, x = 0) => ({ id, x, y, w: 4, h: 2 });
const blocks: OpenAppBlock[] = [
  { ...place("name", 0), type: "field", fieldId: NAME, large: true },
  { ...place("bild", 0, 4), type: "field", fieldId: LABEL },
  { ...place("datum", 2), type: "field", fieldId: FILLED },
  { ...place("preis", 4), type: "field", fieldId: PRICE },
  { ...place("bestellt", 6), type: "linked", fieldId: ORDERS },
];
const page = pageOf(blocks, {
  name: "Weine",
  kind: "list",
  subtitleFieldId: MAKER,
});

/** The entries as the server has them, part by part and by a text in their name. */
function store(all: AppEntry[]) {
  const entries = vi.fn<AppData["entries"]>(
    async (_id, { limit, cursor = "0", q = "" }) => {
      const found = all.filter(({ name }) => name!.includes(q));
      const to = Number(cursor) + limit;
      return {
        items: found.slice(Number(cursor), to),
        next: to < found.length ? String(to) : null,
      };
    },
  );
  const entry = vi.fn<AppData["entry"]>(
    async (id) => all.find((one) => one.id === id) ?? null,
  );
  return { entries, entry };
}

function Chosen({
  data,
  shown = page,
}: {
  data: AppData;
  shown?: typeof page;
}) {
  const [id, open] = useState<string | null>(null);
  return (
    <AppPageBlocks
      page={shown}
      fields={fields}
      timeZone="Europe/Berlin"
      data={data}
      choice={{ id, open, close: () => open(null) }}
    />
  );
}
function Addressed({ data }: { data: AppData }) {
  return (
    <AppPageBlocks
      page={page}
      fields={fields}
      timeZone="Europe/Berlin"
      data={data}
      choice={useEntryAddress()}
    />
  );
}
const row = (name: string) =>
  screen.findByRole("button", { name: new RegExp(`^${name}`) });
const details = (name: string) => screen.findByRole("region", { name });
const search = () => screen.getByRole("searchbox", { name: "Weine suchen" });
const type = (value: string) =>
  fireEvent.change(search(), { target: { value } });
const rows = () =>
  within(screen.getByRole("list", { name: "Weine" }))
    .getAllByRole("button")
    .map(({ textContent }) => textContent);
const wines = [
  wine(1, { [MAKER]: "Weingut Sander" }),
  wine(2, { [MAKER]: "Domaine Lorrel" }),
  wine(3),
];

describe("the list beside its details", () => {
  it("shows the first entry with its values, and the one that is chosen", async () => {
    render(<Chosen data={dataOf(store(wines))} />);
    await details("Wein 1");
    expect(rows()).toEqual([
      "Wein 1Weingut Sander",
      "Wein 2Domaine Lorrel",
      "Wein 3",
    ]);
    expect((await row("Wein 1")).getAttribute("aria-current")).toBe("true");
    fireEvent.click(await row("Wein 2"));
    await details("Wein 2");
    expect((await row("Wein 1")).hasAttribute("aria-current")).toBe(false);
    expect((await row("Wein 2")).getAttribute("aria-current")).toBe("true");
  });

  it("shows the values of an entry, whatever they are", async () => {
    const image = { name: "etikett.png", contentType: "image/png", size: 12 };
    render(
      <Chosen
        data={dataOf(
          store([
            wine(1, {
              [FILLED]: "2026-08-14",
              [LABEL]: [{ id: "f1", ...image }],
              [ORDERS]: ["B-1039", "B-1043"],
            }),
          ]),
        )}
      />,
    );
    const shown = await details("Wein 1");
    expect(
      (await within(shown).findAllByRole("definition")).map(
        ({ textContent }) => textContent,
      ),
    ).toEqual(["Wein 1", "14.08.2026", "–Ohne Wert"]);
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
  });

  it("says so without any entry", async () => {
    const all: AppEntry[] = [];
    render(<Chosen data={dataOf(store(all))} />);
    expect(await screen.findByText("Noch keine Einträge")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("definition")).toBeNull();
    all.push(wine(1));
    await act(
      async () => void document.dispatchEvent(new Event("visibilitychange")),
    );
    await details("Wein 1");
    expect(screen.queryByText("Noch keine Einträge")).toBeNull();
    expect(rows()).toEqual(["Wein 1"]);
  });

  it("shows nothing at all where the account sees no entries", async () => {
    const { container } = render(<Chosen data={dataOf()} />);
    await waitFor(() =>
      expect(screen.queryByRole("searchbox")?.closest(".hidden")).toBeTruthy(),
    );
    expect(container.querySelector("[data-block]")).toBeNull();
  });

  it("goes from entry to entry with the arrows, and past all of them with Tab", async () => {
    render(<Chosen data={dataOf(store(wines))} />);
    const first = await row("Wein 1");
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement!, { key });
    search().focus();
    press("ArrowDown");
    expect(document.activeElement).toBe(first);
    press("ArrowDown");
    press("ArrowDown");
    press("ArrowDown");
    const last = await row("Wein 3");
    expect(document.activeElement).toBe(last);
    // The way with Tab leads to where somebody was.
    expect([last.tabIndex, first.tabIndex]).toEqual([0, -1]);
    press("Home");
    expect(document.activeElement).toBe(first);
    press("ArrowUp");
    expect(document.activeElement).toBe(search());
  });

  it("goes on by itself as long as its end is near", async () => {
    const all = Array.from({ length: 120 }, (_, n) => wine(n + 1));
    const { entries, entry } = store(all);
    render(<Chosen data={dataOf({ entries, entry })} />);
    await waitFor(() => expect(rows()).toHaveLength(120));
    expect(entries.mock.calls.map(([, { cursor }]) => cursor)).toEqual([
      undefined,
      "50",
      "100",
    ]);
    // Coming back brings all of them in as few parts as there can be.
    await act(
      async () => void document.dispatchEvent(new Event("visibilitychange")),
    );
    expect(entries.mock.calls.slice(3).map(([, { limit }]) => limit)).toEqual([
      100, 50,
    ]);
    expect(rows()).toHaveLength(120);
  });

  it("keeps the view beside an entry while another one is chosen", async () => {
    const view = viewOf("list", {}, { y: 8 });
    const both = store(wines);
    const of = vi.fn();
    render(
      <Chosen
        data={dataOf({
          ...both,
          entries: async (blockId, ...asked) => {
            if (blockId) of();
            return both.entries(blockId, ...asked);
          },
        })}
        shown={{ ...page, blocks: [...blocks, view] }}
      />,
    );
    await details("Knappe Weine");
    const list = await screen.findByRole("list", { name: "Weine" });
    await waitFor(() => expect(of).toHaveBeenCalled());
    const before = of.mock.calls.length;
    fireEvent.click(within(list).getByRole("button", { name: /^Wein 2/ }));
    await details("Wein 2");
    expect(of).toHaveBeenCalledTimes(before);
  });
});

describe("the search", () => {
  it("asks the server once somebody stops typing, and says when nothing is found", async () => {
    const { entries, entry } = store(wines);
    render(<Chosen data={dataOf({ entries, entry })} />);
    await details("Wein 1");
    entries.mockClear();
    vi.useFakeTimers();
    type("Wein");
    act(() => vi.advanceTimersByTime(100));
    type("Wein 2 ");
    await act(async () => vi.advanceTimersByTime(300));
    vi.useRealTimers();
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(entries.mock.calls.map(([, { q }]) => q)).toEqual(["Wein 2"]);
    expect(screen.getByText("1 Eintrag gefunden.")).toBeTruthy();
    // What is shown beside it is not what was searched for.
    await details("Wein 1");
    type("Bier");
    expect(await screen.findByText("Nichts gefunden.")).toBeTruthy();
    expect(screen.queryByText("Noch keine Einträge")).toBeNull();
    type("");
    await waitFor(() => expect(rows()).toHaveLength(3));
  });

  it("drops the answer to an earlier text", async () => {
    const both = store(wines);
    let answerLate = () => {};
    const entries: AppData["entries"] = async (id, asked, signal) => {
      if (asked.q === "Wein 1") {
        await new Promise<void>((resolve) => (answerLate = resolve));
      }
      return both.entries(id, asked, signal);
    };
    render(<Chosen data={dataOf({ ...both, entries })} />);
    await details("Wein 1");
    type("Wein 1");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 250)));
    type("Wein 2");
    await waitFor(() => expect(rows()).toEqual(["Wein 2Domaine Lorrel"]));
    await act(async () => answerLate());
    expect(rows()).toEqual(["Wein 2Domaine Lorrel"]);
  });
});

describe("on a phone", () => {
  beforeEach(() => {
    isPhone = true;
  });

  it("is the list first, then the entry, and the way back leads to the same place", async () => {
    const { entries, entry } = store(wines);
    render(<Addressed data={dataOf({ entries, entry })} />);
    const second = await row("Wein 2");
    // Nothing is loaded for details that nobody sees.
    expect(entry).not.toHaveBeenCalled();
    const top = vi.spyOn(second, "getBoundingClientRect");
    top.mockReturnValue(new DOMRect(0, 300, 100, 44));
    fireEvent.click(second);
    await details("Wein 2");
    expect(window.location.search).toBe("?eintrag=wine-2");
    const back = screen.getByRole("button", { name: "Alle Weine" });
    expect(document.activeElement).toBe(back);
    expect(back.hasAttribute("data-edge-back")).toBe(true);
    // The window begins at its top again.
    top.mockReturnValue(new DOMRect(0, 940, 100, 44));
    fireEvent.click(back);
    act(() => void window.dispatchEvent(new Event("popstate")));
    await waitFor(() => expect(document.activeElement).toBe(second));
    expect(window.scrollBy).toHaveBeenLastCalledWith(0, 640);
    expect(window.location.search).toBe("");
    expect(past).toEqual([]);
  });

  it("shows the entry that the address names, and nothing of one that is not there", async () => {
    goTo("/apps/a/p?eintrag=wine-3");
    render(<Addressed data={dataOf(store(wines))} />);
    await details("Wein 3");
    cleanup();
    goTo("/apps/a/p?eintrag=wine-99");
    render(<Addressed data={dataOf(store(wines))} />);
    expect(
      await screen.findByText("Diesen Eintrag gibt es hier nicht"),
    ).toBeTruthy();
    expect(screen.queryByRole("definition")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Alle Weine" }));
    expect(window.location.search).toBe("");
  });
});

it("is without the entry once that is gone", async () => {
  const all = [...wines];
  render(<Chosen data={dataOf(store(all))} />);
  fireEvent.click(await row("Wein 2"));
  await details("Wein 2");
  all.splice(1, 1);
  await act(
    async () => void document.dispatchEvent(new Event("visibilitychange")),
  );
  expect(
    await screen.findByText("Diesen Eintrag gibt es hier nicht"),
  ).toBeTruthy();
  await waitFor(() => expect(rows()).toHaveLength(2));
});
