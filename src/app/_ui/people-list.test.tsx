// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { peopleListQuery, readPeopleList } from "./people-list";
import { MorePeople, PeopleListSearch } from "./people-list-search";
import { selectOf } from "./select-test";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/mitglieder",
  useRouter: () => router,
}));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const role = "00000000-0000-4000-8000-000000000001";
const group = "00000000-0000-4000-8000-000000000002";
const NONE = { text: "", roleId: null, groupId: null };

describe("the address of a list of people", () => {
  it("says what is searched for and how many are shown", async () => {
    const query = { text: "jörg & co", roleId: role, groupId: group };
    const address = peopleListQuery(query, 100);
    const params = Object.fromEntries(new URLSearchParams(address));
    expect(await readPeopleList(Promise.resolve(params))).toEqual({
      ...query,
      shown: 100,
    });
    expect(peopleListQuery(NONE)).toBe("");
  });

  it("takes nothing that cannot be", async () => {
    expect(
      await readPeopleList(
        Promise.resolve({
          suche: [" a ", "b"],
          rolle: "x' OR 1=1",
          gruppe: "",
          anzahl: "-3",
        }),
      ),
    ).toEqual({ ...NONE, text: "a", shown: 50 });
  });
});

describe("the search of a list of people", () => {
  const roles = [
    { id: "other", name: "Mitglied" },
    { id: role, name: "Admin" },
  ];
  const show = (
    query = NONE as Parameters<typeof peopleListQuery>[0],
    total = 50,
  ) =>
    render(
      <PeopleListSearch
        what="Mitglieder"
        query={query}
        total={total}
        roles={roles}
        groups={[{ id: group, name: "Halle 3" }]}
      />,
    );
  const field = () => screen.getByRole<HTMLInputElement>("searchbox");

  it("is there from twelve people on, and as long as something is searched for", () => {
    show(NONE, 11);
    expect(screen.queryByRole("search")).toBeNull();
    cleanup();
    show(NONE, 12);
    expect(field().placeholder).toBe("12 Mitglieder durchsuchen");
    expect(screen.queryByText(/Treffer/)).toBeNull();
    cleanup();
    show({ ...NONE, text: "x" }, 0);
    expect(field().value).toBe("x");
    expect(screen.getByRole("status").textContent).toBe("Niemand gefunden.");
  });

  it("waits for the last letter, and keeps the filters", () => {
    show({ ...NONE, groupId: group });
    fireEvent.change(field(), { target: { value: "a" } });
    act(() => void vi.advanceTimersByTime(100));
    fireEvent.change(field(), { target: { value: "an" } });
    act(() => void vi.advanceTimersByTime(500));
    expect(router.replace.mock.calls).toEqual([
      [`/mitglieder?suche=an&gruppe=${group}`, { scroll: false }],
    ]);
  });

  it("searches at once with Enter and with a filter", () => {
    show();
    fireEvent.change(field(), { target: { value: "an" } });
    fireEvent.submit(screen.getByRole("search"));
    expect(router.replace).toHaveBeenLastCalledWith("/mitglieder?suche=an", {
      scroll: false,
    });
    fireEvent.change(
      selectOf(screen.getByRole("combobox", { name: "Nach Rolle filtern" })),
      { target: { value: role } },
    );
    expect(router.replace).toHaveBeenLastCalledWith(
      `/mitglieder?suche=an&rolle=${role}`,
      { scroll: false },
    );
  });

  it("leads to further ones with what is searched for", () => {
    const more = (count: number) => (
      <MorePeople
        what="Mitglieder"
        query={{ ...NONE, text: "a" }}
        count={count}
        total={70}
      />
    );
    const { rerender, container } = render(more(50));
    expect(container.textContent).toContain("50 von 70 Mitgliedern");
    expect(screen.getByRole("link").getAttribute("href")).toBe(
      "?suche=a&anzahl=100",
    );
    rerender(more(70));
    expect(container.textContent).toBe("");
  });
});
