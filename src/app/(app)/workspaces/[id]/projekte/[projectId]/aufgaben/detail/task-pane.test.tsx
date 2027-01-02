// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

function show(task: string[], children: string[] = []) {
  next.task = task;
  next.children = children;
  const [inSlot, taskId] = task.slice(-2);
  vi.stubGlobal("location", {
    href: "http://localhost/p",
    pathname: inSlot === "(.)aufgaben" ? `/p/aufgaben/${taskId}` : "/p",
    reload,
  });
  render(
    <>
      <a href={`/p/aufgaben/${one}`}>Erste</a>
      <a href={`/p/aufgaben/${two}`}>Zweite</a>
      <TaskPane projectHref="/p" id="p" name="Umbau" color={null}>
        Inhalt der Aufgabe
      </TaskPane>
    </>,
  );
}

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
