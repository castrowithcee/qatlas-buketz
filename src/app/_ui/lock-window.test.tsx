// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Lock, LockChange, LockPeople, LockPerson } from "./lock-people";
import { finderOf, pickPerson, WithPeople } from "./people-test";
import { LockWindow, useLockChange, type LockWindowProps } from "./lock-window";

const Window = (shown: LockWindowProps & { onClose: () => void }) => (
  <LockWindow {...shown} state={useLockChange(shown)} />
);

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const ID = {
  a: "00000000-0000-4000-8000-000000000001",
  b: "00000000-0000-4000-8000-000000000002",
  g: "00000000-0000-4000-8000-000000000003",
};
const anna: LockPerson = { kind: "account", id: ID.a, name: "Anna" };
const bea: LockPerson = { kind: "account", id: ID.b, name: "Bea" };
const kitchen: LockPerson = { kind: "group", id: ID.g, name: "Küche" };
const ALL = [anna, bea, kitchen];
const list = (
  entered: LockPerson[],
  more: Partial<LockPeople> = {},
): LockPeople => ({ entered, hidden: 0, covers: false, from: null, ...more });

const asked = vi.fn<(to: LockChange) => void>();
let refusal: string | null = null;

/** Keeps what it is told, as the page does after a refresh. */
function View({
  lock: before = null,
  people: peopleBefore = null,
  ...more
}: Partial<LockWindowProps>) {
  const [{ lock, people }, setNow] = useState<{
    lock: Lock | null;
    people: LockPeople | null;
  }>({ lock: before, people: peopleBefore });
  return (
    <Window
      what="diese Sache"
      name="Plan"
      lock={lock}
      people={people}
      me={ID.a}
      isIn
      mayEdit
      mayRestrict
      coversLabel="Gilt auch darunter"
      change={async (to) => {
        asked(to);
        if (refusal) return { ok: false, message: refusal };
        const ids = "accounts" in to ? [...to.accounts, ...to.groups] : [];
        setNow({
          lock: to.lock,
          people:
            "covers" in to
              ? list(
                  ALL.filter(({ id }) => ids.includes(id)),
                  { covers: to.covers, hidden: people?.hidden ?? 0 },
                )
              : null,
        });
        return { ok: true, message: "Gespeichert" };
      }}
      editors={{ kind: "page_editors", pageId: "p" }}
      loadGroups={async () => ({ groups: [kitchen] })}
      onClose={() => {}}
      {...more}
    />
  );
}
const show = (props: Partial<LockWindowProps> = {}) =>
  act(
    async () =>
      void render(
        <WithPeople find={finderOf([anna, bea])}>
          <View {...props} />
        </WithPeople>,
      ),
  );
const click = (element: HTMLElement) =>
  act(async () => void fireEvent.click(element));
const button = (name: string) => screen.getByRole("button", { name });
const stage = (name: RegExp) =>
  screen.getByRole<HTMLInputElement>("radio", { name });
const OPEN = /^Alle mit Bearbeitungsrecht/;
const LOCKED = /^Erst nach dem Entsperren/;
const PEOPLE = /^Nur bestimmte Personen/;
const entered = () =>
  within(screen.getByRole("list", { name: "Dürfen bearbeiten" }))
    .getAllByRole("listitem")
    .map(({ textContent }) => textContent);
const restricted = (
  accounts: string[],
  groups: string[] = [],
  covers = false,
) => ({ lock: "restricted", accounts, groups, covers });

describe("for who manages the place", () => {
  it("begins the list with who makes it, and goes back without a question", async () => {
    await show();
    expect(stage(OPEN).checked).toBe(true);
    await click(stage(PEOPLE));
    expect(asked).toHaveBeenLastCalledWith(restricted([ID.a]));
    expect(entered()).toEqual(["AAnna"]);
    await click(stage(LOCKED));
    expect(asked).toHaveBeenLastCalledWith({ lock: "locked" });
    expect(stage(LOCKED).checked).toBe(true);
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("enters people and groups, each only once", async () => {
    await show({ lock: "restricted", people: list([anna]) });
    const add = () => button("Person oder Gruppe hinzufügen");
    // Already there: nothing changes.
    await pickPerson(add(), "Anna");
    expect(asked).not.toHaveBeenCalled();
    await pickPerson(add(), "Bea", "bea");
    expect(asked).toHaveBeenLastCalledWith(restricted([ID.a, ID.b]));
    await pickPerson(add(), "Küche");
    expect(asked).toHaveBeenLastCalledWith(restricted([ID.a, ID.b], [ID.g]));
    expect(entered()).toEqual(["AAnna", "BBea", "Gruppe Küche"]);

    await click(screen.getByRole("switch", { name: "Gilt auch darunter" }));
    expect(asked).toHaveBeenLastCalledWith(
      restricted([ID.a, ID.b], [ID.g], true),
    );
    await click(button("Bea entfernen"));
    expect(asked).toHaveBeenLastCalledWith(restricted([ID.a], [ID.g], true));
  });

  it("says what follows before who acts is taken off, and before the last one is", async () => {
    await show({ lock: "restricted", people: list([anna, bea]) });
    await click(button("Anna entfernen"));
    const self = screen.getByRole("dialog", { name: "Dich selbst entfernen" });
    expect(self.textContent).toContain(
      "Damit kannst du diese Sache danach nur noch lesen.",
    );
    await click(within(self).getByRole("button", { name: "Abbrechen" }));
    expect(asked).not.toHaveBeenCalled();
    await click(button("Anna entfernen"));
    await click(button("Entfernen"));
    expect(asked).toHaveBeenLastCalledWith(restricted([ID.b]));

    await click(button("Bea entfernen"));
    expect(
      screen.getByRole("dialog", { name: "Niemanden mehr eintragen" })
        .textContent,
    ).toContain("niemand mehr diese Sache bearbeiten, auch du nicht");
    await click(button("Entfernen"));
    expect(asked).toHaveBeenLastCalledWith(restricted([]));
    screen.getByText(/^Noch niemand eingetragen/);
  });

  it("does not call the list empty while it knows of others", async () => {
    await show({
      lock: "restricted",
      people: list([bea], { hidden: 1 }),
      isIn: false,
    });
    expect(entered()).toEqual([
      "BBea",
      "und 1 weitere, die du hier nicht siehst",
    ]);
    await click(button("Bea entfernen"));
    expect(asked).toHaveBeenLastCalledWith(restricted([]));
  });

  it("asks before a list with others is lost", async () => {
    await show({ lock: "restricted", people: list([anna, bea]) });
    await click(stage(OPEN));
    expect(asked).not.toHaveBeenCalled();
    expect(stage(PEOPLE).checked).toBe(true);
    await click(button("Liste aufheben"));
    expect(asked).toHaveBeenLastCalledWith({ lock: null });
    expect(stage(OPEN).checked).toBe(true);
  });

  it("says why nothing was changed, and shows what holds", async () => {
    refusal = "Das geht nicht.";
    await show();
    await click(stage(PEOPLE));
    refusal = null;
    expect(screen.getByRole("alert").textContent).toBe("Das geht nicht.");
    expect(stage(OPEN).checked).toBe(true);
  });

  it("shows the list of what is locked besides, and what a change of it ends", async () => {
    await show({ lock: "locked", people: list([anna, bea]) });
    expect(stage(PEOPLE).checked).toBe(true);
    expect(entered()).toEqual(["AAnna", "BBea"]);
    screen.getByText(/^Zusätzlich ist hier .* Das endet, sobald/);
    await click(button("Bea entfernen"));
    expect(asked).toHaveBeenLastCalledWith({
      lock: "restricted",
      accounts: [ID.a],
      groups: [],
      covers: false,
    });
    expect(screen.queryByText(/^Zusätzlich/)).toBeNull();
  });

  it("leaves a list of something above to the place where it is", async () => {
    const from = { where: "dem Ordner", name: "Oben", href: "/oben" };
    const loadGroups = vi.fn();
    await show({
      lock: "restricted",
      people: list([bea], { from, covers: true }),
      loadGroups,
    });
    screen.getByRole("link", { name: "„Oben“" });
    for (const one of screen.getAllByRole<HTMLInputElement>("radio")) {
      expect(one.disabled).toBe(true);
    }
    expect(screen.queryByRole("button", { name: /entfernen/ })).toBeNull();
    expect(loadGroups).not.toHaveBeenCalled();
  });
});

describe("for who only edits", () => {
  it("offers the lock against mistakes alone, and says who decides on the rest", async () => {
    await show({ mayRestrict: false });
    expect(stage(PEOPLE).disabled).toBe(true);
    screen.getByText(/Du bist hier Bearbeiter/);
    await click(stage(LOCKED));
    expect(asked).toHaveBeenLastCalledWith({ lock: "locked" });
  });

  it("only shows the list", async () => {
    await show({
      lock: "restricted",
      people: list([bea, kitchen]),
      mayRestrict: false,
    });
    for (const one of screen.getAllByRole<HTMLInputElement>("radio")) {
      expect(one.disabled).toBe(true);
    }
    expect(entered()).toEqual(["BBea", "Gruppe Küche"]);
    expect(
      screen.queryByRole("button", { name: /entfernen|hinzu/ }),
    ).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("switch").disabled).toBe(true);
  });
});
