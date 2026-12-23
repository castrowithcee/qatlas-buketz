// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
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
import type { PageAnswer } from "./page-actions";
import { PageCommands } from "./page-commands";
import { PageTree } from "./page-tree";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const location = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useRouter: () => router,
}));
const pageAction = vi.hoisted(() => vi.fn());
vi.mock("./page-actions", () => ({ pageAction }));

type Stored = {
  id: string;
  title: string;
  version: number;
  parent: string | null;
};
let pages: Stored[] = [];
/** What the action was asked, and what it answers next. */
let asked: Record<string, FormDataEntryValue>[] = [];
let answer: (form: Record<string, FormDataEntryValue>) => PageAnswer;
let run = 0;
let place = { kind: "teamspace" as const, id: "" };

const page = (
  id: string,
  parent: string | null = null,
  version = 1,
): Stored => ({ id, title: `Seite ${id}`, version, parent });

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  // The store outlives a test, so every test has its own place.
  run += 1;
  place = { kind: "teamspace", id: `ort-${run}` };
  location.pathname = "/";
  asked = [];
  answer = () => ({ status: "done", message: "Erledigt." });
  pageAction.mockImplementation(async (_: unknown, form: FormData) => {
    const fields = Object.fromEntries(form);
    asked.push(fields);
    return answer(fields);
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      const parent = new URL(path, "http://test").searchParams.get("parent");
      return Response.json({
        data: pages
          .filter((one) => one.parent === parent)
          .map(({ id, title, version }) => ({
            id,
            title,
            version,
            hasChildren: pages.some((one) => one.parent === id),
          })),
        nextCursor: null,
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));
async function show(...stored: Stored[]) {
  pages = stored.map((one) => ({
    ...one,
    id: `${run}${one.id}`,
    parent: one.parent && `${run}${one.parent}`,
  }));
  render(
    <PageCommands workspaceId="w" place={place} canEdit>
      <PageTree workspaceId="w" place={place} canEdit />
    </PageCommands>,
  );
  await settle();
}
const trigger = (id: string) =>
  screen.getByRole("button", { name: `Aktionen für Seite ${id}` });
function openMenu(id: string) {
  trigger(id).focus();
  fireEvent.click(trigger(id));
  return within(screen.getByRole("menu", { name: `Aktionen für Seite ${id}` }));
}
async function choose(id: string, name: string) {
  fireEvent.click(openMenu(id).getByRole("menuitem", { name }));
  await settle();
}
async function submit(name: string) {
  const button = within(screen.getByRole("dialog")).getByRole("button", {
    name,
  });
  fireEvent.submit(button.closest("dialog")!.querySelector("form")!);
  await settle();
}

describe("the menu of a page", () => {
  it("holds its items only once it is used", async () => {
    await show(page("a"));
    expect(screen.queryAllByRole("menuitem")).toEqual([]);
    expect(
      openMenu("a")
        .getAllByRole("menuitem")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "Umbenennen",
      "Unterseite anlegen",
      "Typ ändern",
      "Nach oben",
      "Nach unten",
      "Umhängen",
      "An anderen Ort verschieben",
    ]);
  });

  it("leads to the form for a subpage", async () => {
    await show(page("a"));
    await choose("a", "Unterseite anlegen");
    expect(router.push).toHaveBeenCalledWith(
      `/workspaces/w/wissen/${place.id}/seiten/neu?unter=${run}a`,
    );
  });

  it("moves one step and names the place in the order", async () => {
    await show(page("a"), page("b"), page("c", null, 4));
    const disabled = (id: string, name: string) =>
      openMenu(id).getByRole<HTMLButtonElement>("menuitem", { name }).disabled;
    expect(disabled("a", "Nach oben")).toBe(true);
    expect(disabled("a", "Nach unten")).toBe(false);
    expect(disabled("c", "Nach unten")).toBe(true);
    await choose("c", "Nach oben");
    await choose("b", "Nach oben");
    await choose("a", "Nach unten");
    expect(asked.map(({ after }) => after)).toEqual([`${run}a`, "", `${run}b`]);
    expect(asked[0]).toEqual({
      intent: "move",
      workspaceId: "w",
      teamspaceId: place.id,
      pageId: `${run}c`,
      version: "4",
      parentId: "",
      after: `${run}a`,
    });
    expect(screen.getByRole("status").textContent).toBe("Erledigt.");
  });

  it("shows the new order at once and says why something was refused", async () => {
    await show(page("a"), page("b"));
    answer = () => {
      pages.reverse();
      return { status: "refused", message: "Nichts wurde verschoben." };
    };
    await choose("a", "Nach unten");
    expect(screen.getByRole("alert").textContent).toContain(
      "Nichts wurde verschoben.",
    );
    expect(
      screen.getAllByRole("link").map(({ textContent }) => textContent),
    ).toEqual(["Seite b", "Seite a"]);
    expect(document.activeElement).toBe(trigger("a"));
  });

  it("reports a missing answer", async () => {
    await show(page("a"), page("b"));
    pageAction.mockRejectedValue(new Error("network"));
    await choose("a", "Nach unten");
    expect(screen.getByRole("alert").textContent).toContain(
      "Keine Antwort vom Server",
    );
  });
});

describe("the sheets", () => {
  it("keeps the new title through a conflict and saves on top of the other", async () => {
    await show(page("a"));
    await choose("a", "Umbenennen");
    const input = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Titel",
    });
    expect(input.value).toBe("Seite a");
    fireEvent.change(input, { target: { value: "Meiner" } });
    answer = () => ({
      status: "refused",
      message: "Sie heißt jetzt „Anders“.",
      now: { title: "Anders", type: "t", typeName: "Notiz", version: 7 },
    });
    await submit("Speichern");
    expect(screen.getByRole("alert").textContent).toContain("„Anders“");
    expect(input.value).toBe("Meiner");
    answer = () => ({ status: "done", message: "Umbenannt." });
    await submit("Speichern");
    expect(asked.map(({ title, version }) => [title, version])).toEqual([
      ["Meiner", "1"],
      ["Meiner", "7"],
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger("a"));
  });

  it("changes the type from what it is now", async () => {
    await show(page("a"));
    answer = () => ({
      status: "types",
      message: "",
      page: { title: "Seite a", type: "n", typeName: "Notiz", version: 3 },
      types: [
        { id: "n", name: "Notiz" },
        { id: "p", name: "Plan" },
      ],
    });
    await choose("a", "Typ ändern");
    const select = screen.getByRole<HTMLSelectElement>("combobox");
    expect(select.value).toBe("n");
    fireEvent.change(select, { target: { value: "p" } });
    answer = () => ({ status: "done", message: "Geändert." });
    await submit("Speichern");
    expect(asked.at(-1)).toMatchObject({
      intent: "retype",
      type: "p",
      version: "3",
    });
  });

  it("offers every page but the moved one and its own as new parent", async () => {
    await show(
      page("a"),
      page("a1", "a"),
      page("a2", "a1"),
      page("b"),
      page("b1", "b"),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Unterseiten von Seite a" }),
    );
    await settle();
    await choose("a1", "Umhängen");
    const dialog = within(screen.getByRole("dialog"));
    const targets = () =>
      dialog
        .getAllByRole<HTMLInputElement>("radio")
        .map(({ labels, disabled }) =>
          [labels![0]!.textContent, disabled && "-"].filter(Boolean).join(" "),
        );
    for (const id of ["a", "b"]) {
      fireEvent.click(
        dialog.getByRole("button", { name: `Unterseiten von Seite ${id}` }),
      );
    }
    await settle();
    expect(targets()).toEqual([
      "Oberste Ebene",
      "Seite a (liegt jetzt hier) -",
      "Seite b",
      "Seite b1",
    ]);

    fireEvent.click(dialog.getByRole("radio", { name: "Seite b1" }));
    answer = () => {
      pages.find(({ id }) => id === `${run}a1`)!.parent = `${run}b1`;
      return { status: "done", message: "Verschoben." };
    };
    await submit("Umhängen");
    expect(asked.at(-1)).toMatchObject({
      intent: "move",
      parentId: `${run}b1`,
    });
    expect(asked.at(-1)).not.toHaveProperty("after");
    // The way there is open, and the focus is on the page, whose row is a new one.
    await settle();
    expect(document.activeElement).toBe(trigger("a1"));
  });

  const preview = (
    seen: string,
    pageCount: number,
    message = "",
  ): PageAnswer => ({
    status: "preview",
    message,
    version: 2,
    seen,
    pages: pageCount,
    newReaders: [
      { id: "u", name: "Leonie", roleName: "Leser", external: true },
    ],
  });

  it("moves to another place only after what that does was shown", async () => {
    await show(page("a"), page("b"));
    location.pathname = `/workspaces/w/wissen/${place.id}/seiten/${run}a`;
    answer = () => ({
      status: "places",
      message: "",
      places: [
        { kind: "project", id: "p", name: "Shop" },
        { kind: "teamspace", id: "q", name: "Lager" },
      ],
    });
    await choose("a", "An anderen Ort verschieben");
    const select = screen.getByRole<HTMLSelectElement>("combobox");
    expect([...select.options].map(({ text }) => text).slice(1)).toEqual([
      "Shop (Projekt)",
      "Lager (Teamspace)",
    ]);
    fireEvent.change(select, { target: { value: "p" } });
    answer = () => preview("s1", 3);
    await submit("Weiter");
    const shown = () => screen.getByRole("region", { name: "Vorschau" });
    expect(shown().textContent).toContain("3 Seiten kommen nach „Shop“");
    expect(shown().textContent).toContain("Leonie (Leser) Extern");

    // The preview belongs to the place it was made for.
    fireEvent.change(select, { target: { value: "q" } });
    expect(screen.queryByRole("region", { name: "Vorschau" })).toBeNull();
    await submit("Weiter");
    answer = () => preview("s2", 4, "Es hat sich etwas geändert.");
    await submit("Jetzt verschieben");
    expect(asked.at(-1)).toMatchObject({
      intent: "relocate",
      targetId: "q",
      seen: "s1",
      version: "2",
    });
    expect(screen.getByRole("alert").textContent).toContain("etwas geändert");
    expect(shown().textContent).toContain("4 Seiten");

    answer = () => {
      pages.shift();
      return { status: "done", message: "Liegt dort.", href: "/neu" };
    };
    await submit("Jetzt verschieben");
    expect(asked.at(-1)).toMatchObject({ seen: "s2", openPageId: `${run}a` });
    expect(router.replace).toHaveBeenCalledWith("/neu");
    await settle();
    expect(screen.queryByRole("link", { name: "Seite a" })).toBeNull();
    // The row is gone, the focus stays at the pages.
    expect(document.activeElement).not.toBe(document.body);
  });
});
