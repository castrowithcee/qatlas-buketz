// @vitest-environment happy-dom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnownTask } from "@/app/_ui/page-loading/known-task";
import { OpeningContext, type Opening } from "@/app/_ui/page-loading/opening";
import { renderWithTexts } from "@/i18n/test-texts";
import { TaskPane } from "./task-pane";

const one = "00000000-0000-4000-8000-000000000001";
const two = "00000000-0000-4000-8000-000000000002";

const next = vi.hoisted(() => ({
  task: [] as string[],
  children: [] as string[],
  back: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    back: next.back,
    replace: next.replace,
    push: next.push,
  }),
  useSelectedLayoutSegments: (slot?: string) =>
    slot === "task" ? next.task : next.children,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const reload = vi.fn();

function show(task: string[], children: string[] = [], ahead?: Opening) {
  next.task = task;
  next.children = children;
  const [area, taskId] = task.slice(-2);
  vi.stubGlobal("location", {
    href: "http://localhost/p",
    pathname: area === "(.)aufgaben" ? `/p/aufgaben/${taskId}` : "/p",
    reload,
  });
  const ui = (opening: Opening | null) => (
    <>
      <a href={`/p/aufgaben/${one}`}>Erste</a>
      <a href={`/p/aufgaben/${two}`}>Zweite</a>
      <OpeningContext value={opening}>
        <TaskPane projectHref="/p" id="p" name="Umbau" color={null}>
          <p>Inhalt der Aufgabe</p>
          <input aria-label="Titel" />
        </TaskPane>
      </OpeningContext>
    </>
  );
  const { rerender } = renderWithTexts(ui(ahead ?? null));
  /** The router is done with what was asked for last. */
  return (task: string[], ahead: Opening | null = null) => {
    next.task = task;
    rerender(ui(ahead));
  };
}
const inSlot = (id: string) => ["(__SLOT__)", "(.)aufgaben", id];
const giveUp = vi.fn();
const opening = (id: string, known: KnownTask | null): Opening => ({
  pathname: `/p/aufgaben/${id}`,
  known,
  giveUp,
});

describe("TaskPane", () => {
  it("shows nothing without a task in the slot", () => {
    for (const task of [[], ["__DEFAULT__"], ["(__SLOT__)", "einstellungen"]]) {
      show(task);
      expect(screen.queryByRole("dialog")).toBeNull();
      cleanup();
    }
  });

  it("opens a task over the view and closes it by going back", () => {
    show(["(__SLOT__)", "(.)aufgaben", one]);
    expect(
      screen.getByRole("dialog", { name: "Aufgabe" }).textContent,
    ).toContain("Inhalt der Aufgabe");
    expect(
      screen.getByRole("link", { name: "Umbau" }).getAttribute("href"),
    ).toBe("/p");
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    expect(next.back).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it("replaces the open task with another one", () => {
    show(["(__SLOT__)", "(.)aufgaben", one]);
    fireEvent.click(screen.getByText("Zweite"));
    expect(next.replace).toHaveBeenCalledWith(`/p/aufgaben/${two}`, {
      scroll: false,
    });
  });

  it("leaves the open task alone when it is chosen again", () => {
    show(["(__SLOT__)", "(.)aufgaben", one]);
    const isFollowed = fireEvent.click(screen.getByText("Erste"));
    expect(isFollowed).toBe(false);
    expect(next.replace).not.toHaveBeenCalled();
    expect(next.push).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Aufgabe" })).toBeTruthy();
  });

  it("opens another one that is chosen before the way back is done", () => {
    for (const isDone of [false, true]) {
      show(["(__SLOT__)", "(.)aufgaben", one]);
      fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
      const choose = () => fireEvent.click(screen.getByText("Zweite"));
      if (!isDone) choose();
      expect(next.push).not.toHaveBeenCalled();
      window.dispatchEvent(new Event("popstate"));
      // The task still shows until the view is there.
      if (isDone) choose();
      expect(next.push).toHaveBeenCalledExactlyOnceWith(`/p/aufgaben/${two}`, {
        scroll: false,
      });
      expect(next.replace).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
      expect(next.back).toHaveBeenCalledTimes(2);
      cleanup();
      vi.clearAllMocks();
    }
  });

  it("opens it also when the task is gone before the way back is told", () => {
    show(["(__SLOT__)", "(.)aufgaben", one]);
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    fireEvent.click(screen.getByText("Zweite"));
    cleanup();
    window.dispatchEvent(new Event("popstate"));
    expect(next.push).toHaveBeenCalledExactlyOnceWith(`/p/aufgaben/${two}`, {
      scroll: false,
    });
  });

  it("opens with what the view knows, and the task takes its place in the same sheet", () => {
    const status = { name: "In Arbeit", category: "open", mark: "active" };
    const arrive = show(
      [],
      [],
      opening(one, {
        title: "Fundament",
        status: status as KnownTask["status"],
        deadline: "04.03.2031",
        isOverdue: true,
        canEdit: true,
      }),
    );
    const sheet = screen.getByRole("dialog", { name: "Aufgabe" });
    expect(document.activeElement).toBe(sheet);
    expect(screen.getByRole("heading", { name: "Fundament" })).toBeTruthy();
    expect(screen.getByText("In Arbeit")).toBeTruthy();
    expect(screen.getByText("04.03.2031, überfällig")).toBeTruthy();
    // Nothing can be changed yet.
    const content = sheet.querySelector('[aria-busy="true"]')!;
    expect(content.querySelector("button, input, a")).toBeNull();

    arrive(inSlot(one));
    expect(screen.getByRole("dialog", { name: "Aufgabe" })).toBe(sheet);
    expect(document.activeElement).toBe(sheet);
    expect(screen.queryByText("Fundament")).toBeNull();
    expect(screen.getByText("Inhalt der Aufgabe")).toBeTruthy();
    expect(sheet.querySelector("[aria-busy]")).toBeNull();
  });

  it("names nothing that the view does not know", () => {
    show([], [], opening(one, null));
    const sheet = screen.getByRole("dialog", { name: "Aufgabe" });
    expect(sheet.querySelectorAll("[data-bone]").length).toBeGreaterThan(0);
    expect(sheet.querySelector("dt")).toBeNull();
  });

  it("gives up what is still opening when it is closed, and returns the focus", () => {
    const arrive = show([]);
    const link = screen.getByText("Erste");
    link.focus();
    arrive([], opening(one, { title: "Fundament" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(giveUp).toHaveBeenCalledOnce();
    expect(next.back).not.toHaveBeenCalled();
    arrive([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(link);
  });

  it("puts the open task out of sight for the next one, and has it back with its input", () => {
    const arrive = show(inSlot(one));
    const sheet = screen.getByRole("dialog", { name: "Aufgabe" });
    const input = screen.getByRole<HTMLInputElement>("textbox");
    input.focus();
    fireEvent.change(input, { target: { value: "Halb fertig" } });

    arrive(inSlot(one), opening(two, { title: "Mauerwerk" }));
    expect(screen.getByRole("heading", { name: "Mauerwerk" })).toBeTruthy();
    expect(input.closest("[hidden]")).not.toBeNull();
    expect(document.activeElement).toBe(sheet);

    // The address is still that of the first one.
    fireEvent.click(screen.getByText("Erste"));
    expect(giveUp).toHaveBeenCalledOnce();
    expect(next.replace).not.toHaveBeenCalled();
    arrive(inSlot(one));
    expect(screen.getByRole("textbox")).toBe(input);
    expect(input.value).toBe("Halb fertig");

    arrive(inSlot(one), opening(two, { title: "Mauerwerk" }));
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    expect(next.back).toHaveBeenCalledOnce();
  });

  it("loads other pages below aufgaben/, and what follows the form, as a whole", () => {
    for (const [task, children] of [
      [["(__SLOT__)", "(.)aufgaben", "neu"], []],
      [
        ["(__SLOT__)", "(.)aufgaben", one],
        ["aufgaben", "neu"],
      ],
      // From its own history, which was opened by its address.
      [
        ["(__SLOT__)", "(.)aufgaben", one],
        ["aufgaben", one, "verlauf"],
      ],
    ]) {
      show(task!, children!);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(reload).toHaveBeenCalled();
      reload.mockClear();
      cleanup();
    }
  });
});
