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
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Change } from "@/app/_ui/follow-changes";
import { IsRefreshing } from "@/app/_ui/live-place";
import { dropUnsent } from "@/app/_ui/use-save";
import type { BaseEntry } from "@/lib/bases";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { goTo, past, replaced, resetAddress } from "./test-address";
import {
  answerFetch,
  entryOf,
  fieldOf,
  held,
  resetHeld,
  table,
} from "./test-table";
import { saveMark } from "@/app/_ui/test-save-mark";

const tipped = (text: string, root: ParentNode = document) =>
  root.querySelector<HTMLElement>(`[data-tip="${text}"]`);

const server = vi.hoisted(() => ({
  save: vi.fn(),
  describe: vi.fn(),
  read: vi.fn(),
  restore: vi.fn(),
}));
vi.mock("../../../entry-actions", () => ({
  saveEntryValueAction: server.save,
  createEntryAction: vi.fn(),
}));
vi.mock("../../../description-actions", () => ({
  saveEntryDescriptionAction: server.describe,
  readEntryDescriptionAction: server.read,
}));
vi.mock("@/app/_ui/base-trash-actions", () => ({
  restoreBaseAction: server.restore,
}));
vi.mock("next/navigation", () => import("./test-address"));
type Follower = { refresh: () => void; concerns: (change: Change) => boolean };
const followers = vi.hoisted(() => new Set<Follower>());
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges: (follower: Follower) => {
    followers.add(follower);
    return { refreshed() {}, stop: () => void followers.delete(follower) };
  },
}));
/** Something of this base changes, as the stream tells it. */
const tell = (change: Partial<Change>) =>
  act(async () => {
    const told = { baseId: "b", projectId: null, id: "x", kind: "upsert" };
    for (const { concerns, refresh } of [...followers]) {
      if (concerns({ ...told, type: "base_entry", ...change })) refresh();
    }
    await new Promise((resolve) => setTimeout(resolve));
  });

vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 20_000 });

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
beforeEach(() => {
  resetHeld();
  resetAddress();
  goTo("/tabelle?filter=x");
  vi.stubGlobal("fetch", answerFetch);
});
afterEach(() => {
  cleanup();
  dropUnsent();
  for (const mock of Object.values(server)) mock.mockReset();
  vi.unstubAllGlobals();
});

const changeElsewhere = (entries: BaseEntry[]) => {
  held.entries = entries;
  return tell({});
};
const cell = (id: string, scope: ParentNode = document) =>
  scope.querySelector<HTMLElement>(`[data-cell="${id}"]`)!;
const dialog = (name: string) => screen.getByRole("dialog", { name });
const opensDialog = (name: string) => screen.findByRole("dialog", { name });
const button = (name: string) => screen.getByRole("button", { name });
const next = () => fireEvent.click(button("Nächster Eintrag"));
const before = () => fireEvent.click(button("Vorheriger Eintrag"));
const some = (
  count: number,
  valuesOf: (n: number) => BaseEntry["values"] = () => ({}),
) => Array.from({ length: count }, (_, n) => entryOf(`e${n}`, valuesOf(n)));
const settle = (ms = 0) =>
  act(() => new Promise((resolve) => setTimeout(resolve, ms)));

describe("an entry", () => {
  it("opens with a click on its name, over its view and with its address", async () => {
    render(
      table(
        [fieldOf("number")],
        some(2, () => ({ number: 5 })),
      ),
    );
    fireEvent.click(cell("e1:name"));
    const sheet = dialog("Titel e1");
    expect(window.location.search).toBe("?filter=x&eintrag=e1");
    expect(past).toEqual(["/tabelle?filter=x"]);
    expect(within(sheet).getByRole("button", { name: /^Titel e1/ })).toBe(
      cell("e1:name", sheet),
    );
    expect(cell("e1:number", sheet).textContent).toContain("5");
    // Another one takes its place.
    fireEvent.click(cell("e0:name"));
    dialog("Titel e0");
    expect(past).toHaveLength(1);
    fireEvent.click(
      within(dialog("Titel e0")).getByRole("button", { name: "Schließen" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.location.search).toBe("?filter=x");
    expect(past).toEqual([]);
    await settle();
  });

  it.each(["e0", "e1"])(
    "opens %s that is chosen before the way back from e1 is done",
    async (id) => {
      // As in a browser: the address changes some time after going back.
      const back = vi
        .spyOn(History.prototype, "back")
        .mockImplementation(() => {});
      render(table([], some(2)));
      fireEvent.click(cell("e1:name"));
      fireEvent.click(
        within(dialog("Titel e1")).getByRole("button", { name: "Schließen" }),
      );
      fireEvent.click(cell(`${id}:name`));
      expect(back).toHaveBeenCalledOnce();
      act(() => {
        goTo(past.pop()!);
        window.dispatchEvent(new Event("popstate"));
      });
      await opensDialog(`Titel ${id}`);
      expect(window.location.search).toBe(`?filter=x&eintrag=${id}`);
      // The view stays behind it.
      expect(past).toEqual(["/tabelle?filter=x"]);
      back.mockRestore();
      fireEvent.click(
        within(dialog(`Titel ${id}`)).getByRole("button", {
          name: "Schließen",
        }),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(window.location.search).toBe("?filter=x");
      expect(past).toEqual([]);
      await settle();
    },
  );

  it("has its name changed from the table with F2 or the button beside it", () => {
    render(table([], some(1)));
    const box = () =>
      screen.queryByRole("dialog", { name: "Name von „Titel e0“" });
    fireEvent.keyDown(cell("e0:name"), { key: "F2" });
    expect(box()).toBeTruthy();
    fireEvent.keyDown(box()!.querySelector("textarea, input")!, {
      key: "Escape",
    });
    expect(box()).toBeNull();
    expect(document.activeElement).toBe(cell("e0:name"));
    fireEvent.click(tipped("Name ändern")!);
    expect(box()).toBeTruthy();
    expect(window.location.search).toBe("?filter=x");
  });

  it("stands in the place of its view when it is opened by its address", async () => {
    goTo("/tabelle?filter=x&eintrag=e1");
    const [first, second] = some(2);
    const page = table([], [first!, second!], { entry: second });
    expect(renderToStaticMarkup(page)).toContain("Titel e1");
    render(page);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("heading", { name: /^Titel e1/ })).toBeTruthy();
    const close = screen.getByRole("link", { name: "Schließen" });
    expect(close.getAttribute("href")).toBe("/tabelle?filter=x");
    fireEvent.click(close);
    expect(window.location.search).toBe("?filter=x");
    expect(screen.getByRole("table")).toBeTruthy();
    expect(past).toEqual([]);
    await settle();
  });

  it("stays open with another filter, and closing it keeps that", async () => {
    const page = render(table([], some(2)));
    fireEvent.click(cell("e1:name"));
    await settle();
    // The filter leads to the same page with other entries.
    act(() => goTo("/tabelle?filter=y&eintrag=e1"));
    held.entries = [held.entries[0]!, held.entries[1]!];
    page.rerender(table([], held.entries, { options: { sort: [] } }));
    dialog("Titel e1");
    fireEvent.click(
      within(dialog("Titel e1")).getByRole("button", { name: "Schließen" }),
    );
    expect(window.location.search).toBe("?filter=y");
    // Going back leads to where it was opened, not out of the table.
    expect(past).toEqual(["/tabelle?filter=x"]);
  });

  it("goes from the whole page over its view without a way in between", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }));
    goTo("/tabelle?eintrag=e1");
    const [first, second] = some(2);
    render(table([], [first!, second!], { entry: second }));
    fireEvent.click(
      screen.getByRole("menuitemradio", { name: "Seitenleiste" }),
    );
    dialog("Titel e1");
    expect(screen.getByRole("table")).toBeTruthy();
    expect(window.location.search).toBe("?eintrag=e1");
    expect(past).toEqual(["/tabelle"]);
    fireEvent.click(
      within(dialog("Titel e1")).getByRole("button", { name: "Schließen" }),
    );
    expect(window.location.search).toBe("");
    await settle();
  });

  it("tells the router of the address while the page is being read again", async () => {
    const isRefreshing = { current: false };
    render(
      <IsRefreshing value={isRefreshing}>{table([], some(3))}</IsRefreshing>,
    );
    fireEvent.click(cell("e0:name"));
    next();
    await opensDialog("Titel e1");
    expect(replaced).toEqual([]);
    isRefreshing.current = true;
    next();
    await opensDialog("Titel e2");
    expect(replaced).toEqual(["/tabelle?filter=x&eintrag=e2"]);
  });

  it("is told not to be there, whatever the reason", async () => {
    goTo("/tabelle?eintrag=x");
    held.trash = { x: 2 };
    render(table([], some(1), { entry: null }));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("region", { name: "Ergebnis" }).textContent).toBe(
      "Diesen Eintrag gibt es hier nicht, oder du hast keinen Zugriff darauf.",
    );
    fireEvent.click(button("Ergebnis schließen"));
    expect(window.location.search).toBe("");
    expect(screen.queryByRole("region", { name: "Ergebnis" })).toBeNull();
  });
});

describe("the way to the next entry", () => {
  it("leads through those that are not loaded, to both ends, also by keyboard", async () => {
    render(table([], some(52)));
    fireEvent.click(cell("e48:name") ?? cell("e0:name"));
    const start = Number(/e(\d+)$/.exec(window.location.search)![1]);
    for (let n = start + 1; n < 52; n++) {
      next();
      await opensDialog(`Titel e${n}`);
    }
    expect(past).toHaveLength(1);
    expect(button("Nächster Eintrag").getAttribute("aria-disabled")).toBe(
      "true",
    );
    next();
    await waitFor(() =>
      expect(screen.getAllByText("Kein weiterer Eintrag.")).not.toHaveLength(0),
    );
    dialog("Titel e51");
    const keys = { key: "ArrowUp", altKey: true };
    fireEvent.keyDown(dialog("Titel e51"), keys);
    await opensDialog("Titel e50");
    expect(screen.queryByText("Kein weiterer Eintrag.")).toBeNull();
    // In a text they move the cursor, in the table they do nothing.
    const text = document.createElement("input");
    dialog("Titel e50").append(text);
    fireEvent.keyDown(text, keys);
    fireEvent.keyDown(cell("e0:name"), keys);
    await settle();
    dialog("Titel e50");
  });

  it("goes on from its place once the entry is out of the filter", async () => {
    const all = some(4);
    render(table([], all));
    fireEvent.click(cell("e1:name"));
    await settle();
    // The entry is still there, but the view has it no longer.
    vi.stubGlobal("fetch", async (address: string) => {
      const answer = await (await answerFetch(address)).json();
      return Response.json(
        "entry" in answer ? { ...answer, entry: all[1] } : answer,
      );
    });
    await changeElsewhere([all[0]!, all[2]!, all[3]!]);
    dialog("Titel e1");
    expect(document.querySelectorAll("[data-line]")).toHaveLength(3);
    next();
    await opensDialog("Titel e2");
    before();
    await opensDialog("Titel e0");
    expect(button("Vorheriger Eintrag").getAttribute("aria-disabled")).toBe(
      "true",
    );
  });

  it("goes from group to group and leaves out the closed ones", async () => {
    const options: Partial<BaseViewOptions> = {
      group: { fieldId: "single_select" },
    };
    held.groups = ["a", "b", null].map((value) => ({ value, count: 0 }));
    held.within = ({ values }, value) =>
      (values.single_select ?? null) === value;
    const kinds = ["a", "b", null];
    render(
      table(
        [fieldOf("single_select")],
        some(3, (n) => ({ single_select: kinds[n]! })),
        { options },
      ),
    );
    fireEvent.click(document.querySelector(`[data-cell^="e0:name"]`)!);
    next();
    await opensDialog("Titel e1");
    before();
    await opensDialog("Titel e0");
    fireEvent.click(document.querySelector(`[data-cell='group "b"']`)!);
    next();
    await opensDialog("Titel e2");
  });

  it("begins where the server finds an entry that no loaded page has", async () => {
    goTo("/tabelle?eintrag=e60");
    const all = some(70);
    render(table([], all, { entry: all[60] }));
    next();
    await screen.findByRole("heading", { name: /^Titel e61/ });
    expect(held.asked.filter((one) => one.includes("stelle"))).toHaveLength(1);
    expect(window.location.search).toBe("?eintrag=e61");
    before();
    await screen.findByRole("heading", { name: /^Titel e60/ });
    expect(held.asked.filter((one) => one.includes("stelle"))).toHaveLength(1);
  });
});

/** The text field of the description, which stands in for the editor on request. */
async function rawText(): Promise<HTMLTextAreaElement> {
  // The form for a comment has one as well.
  const [first] = await screen.findAllByRole("button", {
    name: "Als Markdown schreiben",
  });
  fireEvent.click(first!);
  return document.querySelector<HTMLTextAreaElement>(
    "textarea[name=description]",
  )!;
}
const described = (text: string, revision: number) =>
  entryOf(
    "e0",
    {},
    { description: text, descriptionRevision: revision, version: revision },
  );
const stored = (text: string, revision: number) => {
  held.entries = [described(text, revision)];
  return {
    status: "saved",
    value: { text, revision },
    version: revision,
    entry: described(text, revision),
  };
};
const change = (input: HTMLElement, value: string) =>
  fireEvent.change(input, { target: { value } });

describe("its description", () => {
  it("saves itself after a pause and on leaving, from the revision that was seen", async () => {
    render(table([], [described("*Alt*  \n", 3)]));
    fireEvent.click(cell("e0:name"));
    const input = await rawText();
    expect(input.value).toBe("*Alt*  \n");
    server.describe.mockResolvedValueOnce(stored("Neu", 4));
    change(input, "Neu");
    expect(saveMark("local")).toBeTruthy();
    expect(server.describe).not.toHaveBeenCalled();
    await waitFor(() => expect(server.describe).toHaveBeenCalledTimes(1));
    expect(server.describe.mock.lastCall).toEqual([
      { workspaceId: "w", baseId: "b", tableId: "t" },
      { entryId: "e0", text: "Neu", revision: 3 },
    ]);
    await waitFor(() => expect(saveMark("confirmed")).toBeTruthy());
    server.describe.mockResolvedValueOnce(stored("Neuer", 5));
    change(input, "Neuer");
    // Closing does not wait for the pause.
    fireEvent.click(
      within(dialog("Titel e0")).getByRole("button", { name: "Schließen" }),
    );
    expect(server.describe.mock.lastCall![1]).toMatchObject({
      text: "Neuer",
      revision: 4,
    });
    await settle();
    expect(sessionStorage.length).toBe(0);
  });

  it("stays as it is and saves nothing when nobody changes it", async () => {
    render(table([], [described("a  b\n* x\n\n\n", 1)]));
    fireEvent.click(cell("e0:name"));
    const input = await rawText();
    fireEvent.click(button("Mit Editor schreiben"));
    await settle(1_200);
    expect(input.value).toBe("a  b\n* x\n\n\n");
    fireEvent.blur(input);
    fireEvent.click(
      within(dialog("Titel e0")).getByRole("button", { name: "Schließen" }),
    );
    expect(server.describe).not.toHaveBeenCalled();
  });

  it("offers both texts when somebody else was faster", async () => {
    render(table([], [described("Alt", 1)]));
    fireEvent.click(cell("e0:name"));
    const input = await rawText();
    const refusal = {
      status: "refused",
      message: "Inzwischen geändert.",
      current: { text: "Fremd", revision: 2 },
    };
    server.describe.mockResolvedValueOnce(refusal);
    change(input, "Mein");
    fireEvent.blur(input);
    const theirs = await screen.findByRole("region", {
      name: "Aktueller Stand",
    });
    expect(theirs.textContent).toContain("Fremd");
    expect(
      screen.getByRole("region", { name: "Deine Eingabe" }).textContent,
    ).toContain("Mein");
    // Neither the pause nor closing decides it.
    change(input, "Mein Text");
    await settle(1_200);
    expect(server.describe).toHaveBeenCalledTimes(1);
    server.describe.mockResolvedValueOnce(stored("Mein Text", 3));
    fireEvent.click(button("Deine Eingabe übernehmen"));
    await waitFor(() => expect(saveMark("confirmed")).toBeTruthy());
    expect(server.describe.mock.lastCall![1]).toEqual({
      entryId: "e0",
      text: "Mein Text",
      revision: 2,
    });

    server.describe.mockResolvedValueOnce({
      ...refusal,
      current: { text: "Fremd 2", revision: 4 },
    });
    change(input, "Doch");
    fireEvent.blur(input);
    fireEvent.click(
      await screen.findByRole("button", { name: "Aktuellen Stand behalten" }),
    );
    expect(input.value).toBe("Fremd 2");
    expect(sessionStorage.length).toBe(0);
  });

  it("outlives a lost connection, closing and loading the page again", async () => {
    render(table([], [described("Alt", 1)]));
    fireEvent.click(cell("e0:name"));
    server.describe.mockRejectedValueOnce(new Error("offline"));
    const input = await rawText();
    change(input, "Mein");
    fireEvent.blur(input);
    expect(await screen.findByText(/hat nicht geantwortet/)).toBeTruthy();
    server.describe.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(
      within(dialog("Titel e0")).getByRole("button", { name: "Schließen" }),
    );
    await screen.findByText(/^Beschreibung von „Titel e0“/);
    const kept = { ...sessionStorage };
    expect(Object.keys(kept)).toEqual([
      "buketz.unsent:me:project:b:table:t:entry:e0:description",
    ]);

    cleanup();
    dropUnsent();
    for (const [key, text] of Object.entries(kept)) {
      sessionStorage.setItem(key, text);
    }
    render(table([], [described("Alt", 1)]));
    server.describe.mockResolvedValueOnce(stored("Mein", 2));
    fireEvent.click(button("Eintrag öffnen"));
    await waitFor(() =>
      expect(server.describe.mock.lastCall![1]).toEqual({
        entryId: "e0",
        text: "Mein",
        revision: 1,
      }),
    );
    await waitFor(() => expect(sessionStorage.length).toBe(0));
  });

  it("is only read without the right to edit, and the own text can be copied", async () => {
    const entry = described("Alt", 1);
    const page = render(table([], [entry]));
    fireEvent.click(cell("e0:name"));
    change(await rawText(), "Mein");
    server.read.mockResolvedValue({ revision: 1, content: <p>Gerendert</p> });
    page.rerender(table([], [entry], { canEdit: false }));
    expect(await screen.findByText("Gerendert")).toBeTruthy();
    expect(document.querySelector("textarea[name=description]")).toBeNull();
    const own = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Beschreibung",
    });
    expect([own.value, own.readOnly]).toEqual(["Mein", true]);
  });
});

describe("an entry that goes while it is open", () => {
  it("stays to be read and restored by who may do that", async () => {
    render(table([fieldOf("number")], [described("Alt", 1)]));
    fireEvent.click(cell("e0:name"));
    change(await rawText(), "Mein");
    held.trash = { e0: 2 };
    await changeElsewhere([]);
    const sheet = dialog("Titel e0");
    expect(
      within(sheet).getByText("Dieser Eintrag wurde gelöscht."),
    ).toBeTruthy();
    expect(tipped("F-number ändern", sheet)).toBeNull();
    const input = sheet.querySelector<HTMLTextAreaElement>(
      "textarea[name=description]",
    )!;
    expect([input.value, input.disabled]).toEqual(["Mein", true]);
    await settle(1_200);
    expect(server.describe).not.toHaveBeenCalled();

    held.entries = [described("Alt", 1)];
    server.restore.mockResolvedValueOnce({
      status: "restored",
      version: 3,
      notes: [],
    });
    server.describe.mockResolvedValueOnce(stored("Mein", 2));
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Wiederherstellen" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Dieser Eintrag wurde gelöscht.")).toBeNull(),
    );
    expect(server.restore).toHaveBeenCalledWith({
      kind: "entries",
      baseId: "b",
      tableId: "t",
      entries: [{ id: "e0", version: 2 }],
    });
    expect(tipped("F-number ändern", sheet)).toBeTruthy();
    await waitFor(() =>
      expect(server.describe.mock.lastCall![1]).toMatchObject({ text: "Mein" }),
    );
  });

  it("leaves nothing but the own text otherwise, once", async () => {
    render(table([], [described("Geheimer Anfang.", 1)]));
    fireEvent.click(cell("e0:name"));
    change(await rawText(), "Geheimer Anfang. Mein Zusatz");
    await changeElsewhere([]);
    const sheet = dialog("Nicht mehr verfügbar");
    expect(
      within(sheet).getByRole<HTMLTextAreaElement>("textbox", {
        name: "Beschreibung",
      }).value,
    ).toBe("Mein Zusatz");
    expect(document.body.innerHTML).not.toContain("Geheimer");
    expect(document.body.innerHTML).not.toContain("Titel e0");
    expect(sessionStorage.length).toBe(0);
    fireEvent.click(within(sheet).getByRole("button", { name: "Schließen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
