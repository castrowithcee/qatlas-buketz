// @vitest-environment happy-dom
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handOver } from "@/app/_ui/own-text";
import { dropUnsent, taskKey, useSave } from "@/app/_ui/use-save";
import { NotFoundPage } from "./not-found-page";

const next = vi.hoisted(() => ({ pathname: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => next.pathname }));

const fetched = vi.fn();
beforeEach(() => vi.stubGlobal("fetch", fetched));
afterEach(() => {
  cleanup();
  dropUnsent();
  vi.unstubAllGlobals();
  fetched.mockReset();
});

function enter(task: string, body: string) {
  const { result, unmount } = renderHook(() =>
    useSave({
      key: `${taskKey("a", "p", task)}comment-new`,
      value: { body: "" },
      version: 0,
      send: () => new Promise<never>(() => {}),
    }),
  );
  act(() => result.current.edit({ body }));
  unmount();
}
async function open(pathname: string, status: number) {
  next.pathname = pathname;
  fetched.mockResolvedValue({ status });
  render(<NotFoundPage accountId="a" />);
  await act(async () => {});
}
const offered = () =>
  screen
    .queryAllByRole<HTMLTextAreaElement>("textbox")
    .map(({ value }) => value);
const heading = () => screen.getByRole("heading").textContent;

describe("NotFoundPage", () => {
  it("offers what was entered in the lost task, and leaves the rest of the project", async () => {
    enter("one", "Eins");
    enter("two", "Zwei");
    await open("/workspaces/w/projekte/p/aufgaben/one", 200);
    expect(fetched).toHaveBeenCalledWith("/api/v1/projects/p?fields=id");
    expect(heading()).toBe("Nicht mehr verfügbar");
    expect(offered()).toEqual(["Eins"]);
    expect(sessionStorage.length).toBe(1);
  });

  it("offers everything of a lost project", async () => {
    enter("one", "Eins");
    enter("two", "Zwei");
    await open("/workspaces/w/projekte/p/board", 404);
    expect(offered()).toEqual(["Eins", "Zwei"]);
    expect(sessionStorage.length).toBe(0);
  });

  it("offers what a lost page handed over, once", async () => {
    sessionStorage.setItem(
      "buketz.unsent:lost:a",
      JSON.stringify([{ label: "Kommentar", text: "Eins" }]),
    );
    await open("/workspaces/w/projekte/p", 404);
    expect(heading()).toBe("Nicht mehr verfügbar");
    expect(offered()).toEqual(["Eins"]);
    cleanup();
    await open("/workspaces/w/projekte/p", 404);
    expect(offered()).toEqual([]);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("asks nothing and offers nothing otherwise", async () => {
    await open("/workspaces/w/projekte/p/aufgaben/one", 404);
    expect(fetched).not.toHaveBeenCalled();
    expect(heading()).toBe("Nicht gefunden");
    cleanup();
    enter("one", "Eins");
    await open("/workspaces/w/projekte/p/aufgaben/one", 500);
    expect(offered()).toEqual([]);
    expect(sessionStorage.length).toBe(1);
  });

  // The last one: from here on this document only waits for the next load.
  it("leaves what this document hands over to the next one", async () => {
    handOver("a", [{ label: "Kommentar", text: "Eins" }]);
    for (let time = 0; time < 2; time++) {
      await open("/workspaces/w/projekte/p", 404);
      expect(offered()).toEqual(["Eins"]);
      cleanup();
    }
  });
});
