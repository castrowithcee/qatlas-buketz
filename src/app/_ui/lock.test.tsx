// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { finderOf, pickPerson, WithPeople } from "./people-test";
import {
  LockMark,
  LockNotice,
  LockScope,
  RestrictionNotice,
  type SetLock,
} from "./lock";
import type { LockPeople } from "./lock-people";
import { offerUndo, UndoHost } from "./undo";

afterEach(() => {
  cleanup();
  offerUndo(null);
});

const answers = { true: "Gesperrt. Mehr nicht.", false: "Entsperrt" };
const asked = vi.fn();

function View({ canSet = true, wasLocked = false }) {
  const [isLocked, setLocked] = useState(wasLocked);
  const change: SetLock = async (next) => {
    asked(next);
    setLocked(next);
    return { ok: true, message: answers[`${next}`] };
  };
  const setLock = canSet ? change : undefined;
  return (
    <>
      <LockMark lock={isLocked ? "locked" : null} setLock={setLock} />
      {isLocked && <LockNotice setLock={setLock}>Hier ist zu.</LockNotice>}
      <UndoHost />
    </>
  );
}
const click = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));

it("locks with one click, says so and takes it back", async () => {
  render(<View />);
  expect(screen.queryByText("Hier ist zu.")).toBeNull();
  const button = screen.getByRole("button", { name: "Offen, sperren" });
  await click("Offen, sperren");
  expect(asked).toHaveBeenLastCalledWith(true);
  screen.getByText("Hier ist zu.");
  expect(screen.getByRole("status").textContent).toContain(answers.true);
  // The same button, so that the focus stays on it.
  expect(screen.getByRole("button", { name: "Gesperrt, entsperren" })).toBe(
    button,
  );

  await click("Rückgängig");
  expect(asked).toHaveBeenLastCalledWith(false);
  expect(screen.getByRole("status").textContent).toContain(answers.false);
  expect(screen.queryByText("Hier ist zu.")).toBeNull();
});

it("unlocks from the note, and leaves the focus at the lock", async () => {
  render(<View wasLocked />);
  screen.getByRole("button", { name: "Entsperren" }).focus();
  await click("Entsperren");
  await act(() => new Promise((done) => setTimeout(done, 10)));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Offen, sperren" }),
  );
});

it("offers no way back where nobody could lock it again", async () => {
  const setLock: SetLock = async () => ({
    ok: true,
    message: "Entsperrt",
    isFinal: true,
  });
  render(
    <>
      <LockMark lock="locked" setLock={setLock} />
      <UndoHost />
    </>,
  );
  await click("Gesperrt, entsperren");
  screen.getByText("Entsperrt");
  expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
});

it("shows everybody else only that it is locked", () => {
  const { unmount } = render(<View canSet={false} />);
  expect(document.body.textContent).toBe("");
  unmount();
  render(<View canSet={false} wasLocked />);
  screen.getByText("Gesperrt");
  screen.getByText("Hier ist zu.");
  expect(screen.queryByRole("button")).toBeNull();
});

it("says why nothing was changed", async () => {
  const refuse = async () => ({ ok: false, message: "Das geht nicht." });
  render(
    <>
      <LockMark lock={null} setLock={refuse} />
      <UndoHost />
    </>,
  );
  await click("Offen, sperren");
  screen.getByText("Das geht nicht.");
  expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
});

describe("what is left to certain people", () => {
  const people: LockPeople = {
    entered: [
      { kind: "account", id: "b", name: "Bea" },
      { kind: "group", id: "g", name: "Küche" },
    ],
    hidden: 2,
    covers: false,
    from: null,
  };
  const setLock = vi.fn();
  const show = (opens: boolean, isIn = false, shown: LockPeople = people) =>
    render(
      <LockScope
        what="diese Sache"
        name="Plan"
        lock="restricted"
        people={shown}
        me="a"
        isIn={isIn}
        mayEdit={opens}
        mayRestrict={false}
        change={vi.fn()}
        editors={{ kind: "page_editors", pageId: "p" }}
        loadGroups={vi.fn()}
      >
        <LockMark
          lock="restricted"
          setLock={opens ? setLock : undefined}
          opens={opens}
        />
        <RestrictionNotice what="Diese Sache" isIn={isIn} people={shown} />
      </LockScope>,
    );
  const openWindow = () =>
    screen.queryByRole("dialog", { name: "Wer darf „Plan“ bearbeiten?" });

  it("opens the window with a click on the lock, and never unlocks", async () => {
    show(true);
    const button = screen.getByRole("button", { name: /^Eingeschränkt/ });
    button.focus();
    await click(button.getAttribute("aria-label")!);
    expect(openWindow()).not.toBeNull();
    expect(setLock).not.toHaveBeenCalled();
    await click("Fertig");
    expect(openWindow()).toBeNull();
    expect(document.activeElement).toBe(button);
    await click("Festlegen, wer bearbeiten darf");
    expect(openWindow()).not.toBeNull();
  });

  it("shows who only reads that it is so and for whom, without a way in the head", async () => {
    show(false);
    screen.getByText("Eingeschränkt");
    expect(screen.queryByRole("button", { name: /festlegen/i })).toBeNull();
    screen.getByText("Diese Sache dürfen nur bestimmte Personen bearbeiten");
    expect(
      screen.getAllByRole("listitem").map(({ textContent }) => textContent),
    ).toEqual(["BBea", "Gruppe Küche", "und 2 weitere"]);
    await click("Ansehen");
    expect(openWindow()).not.toBeNull();
  });

  it("tells who is among them so, and where the list is", () => {
    const from = { where: "dem Ordner", name: "Oben", href: "/oben" };
    show(true, true, { ...people, entered: [], hidden: 0, from });
    screen.getByText("Du gehörst zu den Personen, die hier bearbeiten dürfen");
    screen.getByText("Noch niemand eingetragen");
    expect(
      screen.getByRole("link", { name: "„Oben“" }).getAttribute("href"),
    ).toBe("/oben");
  });

  it("names nobody where that is not known", () => {
    render(<RestrictionNotice what="Diese Sache" isIn={false} />);
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText(/eingetragen/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

it("still knows a change that is under way when the window is opened again", async () => {
  // happy-dom has no popover API.
  HTMLElement.prototype.hidePopover ??= () => {};
  const asked = vi.fn(() => new Promise<never>(() => {}));
  const [anna] = ["Anna"].map((name) => ({
    ...{ kind: "account" as const, id: name, name },
  }));
  const kitchen = {
    ...{ kind: "group" as const, name: "Küche" },
    id: "00000000-0000-4000-8000-000000000001",
  };
  render(
    <WithPeople find={finderOf([])}>
      <LockScope
        what="diese Sache"
        name="Plan"
        lock="restricted"
        people={{ entered: [anna!], hidden: 0, covers: false, from: null }}
        me="Anna"
        isIn
        mayEdit
        mayRestrict
        change={asked}
        editors={{ kind: "page_editors", pageId: "p" }}
        loadGroups={async () => ({ groups: [kitchen] })}
      >
        <LockMark lock="restricted" opens />
      </LockScope>
    </WithPeople>,
  );
  const open = () => click("Festlegen, wer bearbeiten darf");
  await open();
  await pickPerson(
    screen.getByRole("button", { name: "Person oder Gruppe hinzufügen" }),
    "Küche",
  );
  await click("Fertig");
  await open();
  // Otherwise the list would go with the group on it, and nobody would have been asked.
  await act(
    async () =>
      void fireEvent.click(
        screen.getByRole("radio", { name: /^Alle mit Bearbeitungsrecht/ }),
      ),
  );
  screen.getByRole("dialog", { name: "Liste aufheben" });
  expect(asked).toHaveBeenCalledOnce();
});
