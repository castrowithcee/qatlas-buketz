// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
import type { PeoplePage, PeopleScope } from "@/lib/people/rules";
import { Select } from "./choice";
import { PeoplePopover } from "./people-popover";
import { groupOptions, type FindPeople } from "./people-search";
import { finderOf, WithPeople } from "./people-test";
import { selectOf } from "./select-test";

// happy-dom has no popover API. Opening and the top layer are the browser's part.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  vi.stubGlobal("CSS", { escape: (text: string) => text });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PEOPLE = [
  { id: id(1), name: "Anna Weber", groups: [{ id: "g", name: "Design" }] },
  { id: id(2), name: "Bela Kern", external: true },
  { id: "me", name: "Mara Vogt", email: "mara@example.org" },
  { id: id(3), name: "Zoe Lang" },
];
const scope: PeopleScope = { kind: "assignees", at: { placeIds: ["p"] } };

const field = (
  find: FindPeople,
  more: Partial<Parameters<typeof Select>[0]> = {},
) => (
  <WithPeople find={find}>
    <form aria-label="Formular">
      <Select
        label="Zuständig"
        name="who"
        empty="Niemand"
        people={{ scope }}
        {...more}
      />
    </form>
  </WithPeople>
);
const trigger = () => screen.getByRole("combobox", { name: "Zuständig" });
const texts = () =>
  screen.getAllByRole("option").map(({ textContent }) => textContent);
/** The listed people once the server has answered, without what the closed control holds. */
const listed = (expected: string[]) =>
  waitFor(() => expect(texts()).toEqual(expected));
async function open() {
  fireEvent.click(trigger());
  await screen.findByRole("listbox");
  await act(async () => {});
}
/** As typed: React Aria goes by what the browser says about it before. */
function type(text: string) {
  const search = screen.getByRole("searchbox");
  act(() => {
    search.dispatchEvent(
      new InputEvent("beforeinput", { inputType: "insertText" }),
    );
  });
  fireEvent.change(search, { target: { value: text } });
}
function press(key: string) {
  fireEvent.keyDown(document.activeElement!, { key });
  fireEvent.keyUp(document.activeElement!, { key });
}

const ALL = [
  "Niemand",
  "MVMara Vogtmara@example.org",
  "AWAnna WeberDesign",
  "BKBela Kern Extern",
  "ZLZoe Lang",
];

describe("a choice of people", () => {
  it("asks the server, tells people apart and sends the chosen one", async () => {
    const find = vi.fn(finderOf(PEOPLE));
    const onChange = vi.fn();
    render(field(find, { onChange: ({ target }) => onChange(target.value) }));
    expect(find).not.toHaveBeenCalled();
    await open();
    await listed(ALL);
    // Also for a few: they are searched, not looked through.
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));

    type("we");
    press("Enter");
    expect(onChange).not.toHaveBeenCalled();
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(id(1)));
    expect(find).toHaveBeenLastCalledWith(scope, { text: "we", recent: [] });
    expect(trigger().textContent).toBe("AWAnna Weber");
    expect(document.activeElement).toBe(trigger());
    const form = screen.getByRole<HTMLFormElement>("form");
    expect(new FormData(form).get("who")).toBe(id(1));
    // Taking it back needs nobody to be found.
    form.reset();
    await waitFor(() => expect(trigger().textContent).toBe("Niemand"));
  });

  it("goes with the arrows, and Escape gives the focus back", async () => {
    render(field(finderOf(PEOPLE)));
    trigger().focus();
    // A letter on the closed control starts the search.
    press("z");
    await screen.findByRole("listbox");
    await listed(["ZLZoe Lang"]);
    press("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger());
    press("ArrowDown");
    await screen.findByRole("listbox");
    await listed(ALL);
    press("ArrowDown");
    press("ArrowDown");
    press("Enter");
    expect(selectOf(trigger()).value).not.toBe("");
  });

  it("drops the answer to an earlier text", async () => {
    const waiting = new Map<string, (page: PeoplePage) => void>();
    const find: FindPeople = (_scope, { text }) =>
      new Promise((resolve) => waiting.set(text, resolve));
    const answer = (text: string, name: string) =>
      act(async () =>
        waiting.get(text)!({
          items: [{ id: name, name, email: null, groups: [], external: false }],
          next: null,
        }),
      );
    render(field(find));
    await open();
    expect(screen.getByRole("status").textContent).toBe("Wird geladen…");
    type("a");
    await waitFor(() => expect(waiting.has("a")).toBe(true));
    type("an");
    await waitFor(() => expect(waiting.has("an")).toBe(true));
    await answer("an", "Anna");
    expect(texts()).toEqual(["AAnna"]);
    await answer("a", "Arno");
    await answer("", "Bela");
    expect(texts()).toEqual(["AAnna"]);
    // What is always there is found by its beginning, behind the people.
    type("ni");
    await waitFor(() => expect(waiting.has("ni")).toBe(true));
    await answer("ni", "Nina");
    expect(texts()).toEqual(["NNina", "Niemand"]);
  });

  it("says when nobody is found and when the server does not answer", async () => {
    let isDown = false;
    const answers = finderOf(PEOPLE);
    render(
      field((...asked) =>
        isDown ? Promise.reject(new Error("offline")) : answers(...asked),
      ),
    );
    await open();
    type("xyz");
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Nichts gefunden"),
    );
    press("Enter");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    isDown = true;
    type("xy");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "nicht geladen",
    );
  });

  it("remembers those chosen last, by account and workspace, and only their ids", async () => {
    const find = vi.fn(finderOf(PEOPLE));
    const { unmount } = render(field(find));
    await open();
    await listed(ALL);
    fireEvent.click(screen.getByRole("option", { name: /Zoe Lang/ }));
    expect(Object.entries({ ...localStorage })).toEqual([
      ["qatlas-one:people:me:", `["${id(3)}"]`],
    ]);
    unmount();

    render(field(find));
    await open();
    await listed([
      "Niemand",
      "MVMara Vogtmara@example.org",
      "ZLZoe Lang",
      "AWAnna WeberDesign",
      "BKBela Kern Extern",
    ]);
    expect(find).toHaveBeenLastCalledWith(scope, {
      text: "",
      recent: [id(3)],
    });
    expect(screen.getByRole("group", { name: "Zuletzt" }).textContent).toBe(
      "ZuletztZLZoe Lang",
    );
    expect(screen.getByRole("group", { name: "Alle Personen" })).toBeTruthy();
  });

  it("goes by the server where that knows who came last", async () => {
    const answer = finderOf(PEOPLE);
    const recent = [id(2)];
    const find = vi.fn<FindPeople>(async (asked, input) => ({
      ...(await answer(asked, { ...input, recent })),
      recent,
    }));
    render(field(find));
    await open();
    await listed([ALL[0]!, ALL[1]!, ALL[3]!, ALL[2]!, ALL[4]!]);
    expect(screen.getByRole("group", { name: "Zuletzt" }).textContent).toBe(
      "ZuletztBKBela Kern Extern",
    );
  });

  it("works without the storage of the browser, or with something else in it", async () => {
    localStorage.setItem("qatlas-one:people:me:", '{"no":"list"}');
    const find = vi.fn(finderOf(PEOPLE));
    render(field(find));
    await open();
    await listed(ALL);
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
      clear() {},
    });
    fireEvent.click(screen.getByRole("option", { name: /Zoe Lang/ }));
    expect(trigger().textContent).toBe("ZLZoe Lang");
    vi.unstubAllGlobals();
  });

  it("keeps somebody chosen who is locked or gone", async () => {
    render(
      field(finderOf(PEOPLE), {
        defaultValue: "gone",
        people: { scope, known: [{ id: "gone", name: "Cy Alt" }] },
      }),
    );
    expect(trigger().textContent).toBe("CACy Alt");
    await open();
    await listed(["Niemand", "CACy Alt", ...ALL.slice(1)]);
    expect(
      screen
        .getByRole("option", { name: "Cy Alt" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    type("cy");
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Nichts gefunden"),
    );
    press("Escape");
    expect(selectOf(trigger()).value).toBe("gone");
  });

  it("takes several, and fetches more people once the end comes near", async () => {
    const many = Array.from({ length: 45 }, (_, n) => ({
      id: id(n),
      name: `Person ${n}`,
    }));
    const find = vi.fn(finderOf(many));
    const picked = vi.fn();
    function Host() {
      const [chosen, setChosen] = useState<string[]>([]);
      return (
        <WithPeople find={find}>
          <PeoplePopover
            label="Personen"
            people={{ scope, outside: [{ id: "old", name: "Alt" }] }}
            fixed={[{ id: "ich", name: "Ich" }]}
            chosen={chosen}
            multiple
            anchor={() => ({ left: 0, right: 0, top: 0, bottom: 0 })}
            onPick={(one) => {
              picked(one);
              setChosen((all) => [...all, one]);
            }}
            onClose={() => {}}
          />
        </WithPeople>
      );
    }
    render(<Host />);
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(texts()).toHaveLength(22));
    expect(texts().at(-1)).toBe("AAlt");
    expect(
      screen.getByRole("group", { name: "Außerdem genannt" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "Person 1" }));
    fireEvent.click(screen.getByRole("option", { name: "Alt" }));
    expect(picked.mock.calls).toEqual([[id(1)], ["old"]]);

    for (const [name, value] of Object.entries({
      clientHeight: 100,
      scrollHeight: 800,
      scrollTop: 650,
    })) {
      Object.defineProperty(list, name, { value });
    }
    fireEvent.scroll(list);
    await waitFor(() => expect(texts().length).toBeGreaterThan(40));
    expect(new Set(texts()).size).toBe(texts().length);
    // From the first page on, those chosen last count the same.
    expect(find.mock.calls.every(([, { recent }]) => recent.length === 0)).toBe(
      true,
    );
  });

  it("offers groups behind the people, and before those who are only found by them", async () => {
    const groups = groupOptions([
      { id: "g", name: "Design" },
      { id: "w", name: "Webteam" },
    ]);
    render(field(finderOf(PEOPLE), { people: { scope, besides: groups } }));
    await open();
    await listed([...ALL, "Design", "Webteam"]);
    type("web");
    await listed(["AWAnna WeberDesign", "Webteam"]);
    type("des");
    await listed(["Design", "AWAnna WeberDesign"]);
    fireEvent.click(screen.getByRole("option", { name: "Design" }));
    expect(selectOf(trigger()).value).toBe("group:g");
    expect(trigger().textContent).toBe("Design");
  });

  it("takes an address that finds nobody as it was typed, where that is wanted", async () => {
    const people = { scope, address: "Als Gast einladen" };
    const { rerender } = render(field(finderOf(PEOPLE), { people }));
    await open();
    type("neu@example.org");
    await listed(["neu@example.orgAls Gast einladen"]);
    fireEvent.click(screen.getByRole("option"));
    expect(selectOf(trigger()).value).toBe("neu@example.org");
    expect(trigger().textContent).toContain("neu@example.org");
    rerender(field(finderOf(PEOPLE)));
    await open();
    type("neu@example.org");
    await screen.findByText("Nichts gefunden");
    expect(screen.queryByText("Als Gast einladen")).toBeNull();
  });
});
