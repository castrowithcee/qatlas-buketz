// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seekAreaPage } from "@/app/_ui/area-return";
import { draftOf } from "@/app/_ui/chat/kept-text";
import { QUIET_MS } from "@/app/_ui/follow-changes";
import { readChanges, writeChange } from "@/app/_ui/local-changes";
import { handOver } from "@/app/_ui/own-text";
import { dropUnsent, projectKey, taskKey, useSave } from "@/app/_ui/use-save";
import { noteShownPage } from "@/app/_ui/page-tree-store";
import { NotFoundPage } from "./not-found-page";

const next = vi.hoisted(() => ({ pathname: "" }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => next.pathname,
  useRouter: () => router,
}));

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
  // The device answers later than the next turn.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
}
const offered = () =>
  screen
    .queryAllByRole<HTMLTextAreaElement>("textbox")
    .map(({ value }) => value);
const heading = () => screen.getByRole("heading").textContent;

describe("NotFoundPage", () => {
  it("gives way to the overview for who only chose the area, unless there is something entered", async () => {
    const page = "/workspaces/w/projekte/p/aufgaben/one";
    window.history.replaceState(null, "", page);
    seekAreaPage(page, "/workspaces/w/projekte");
    await open(page, 404);
    expect(router.replace).toHaveBeenCalledWith("/workspaces/w/projekte");
    expect(document.body.textContent).toBe("");
    cleanup();
    router.replace.mockClear();
    enter("one", "Eins");
    seekAreaPage(page, "/workspaces/w/projekte");
    await open(page, 404);
    expect(router.replace).not.toHaveBeenCalled();
    expect(offered()).toEqual(["Eins"]);
    window.history.replaceState(null, "", "/");
  });

  it("says of a page that was just open that it is gone, of no other", async () => {
    noteShownPage("/workspaces/w/wissen/t/seiten/one");
    await open("/workspaces/w/wissen/t/seiten/two", 200);
    expect(heading()).toBe("Nicht gefunden");
    cleanup();
    await open("/workspaces/w/wissen/t/seiten/one", 200);
    expect(heading()).toBe("Nicht mehr verfügbar");
    expect(screen.getByRole("status").textContent).toContain("gelöscht");
  });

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

  it("offers what was entered in the tables of a lost base", async () => {
    const { result, unmount } = renderHook(() =>
      useSave<Record<string, string[]>>({
        key: `${projectKey("a", "b")}table:t:entry:e:field.f`,
        value: { f: [] },
        version: 0,
        send: () => new Promise<never>(() => {}),
      }),
    );
    act(() => result.current.edit({ f: ["Eins"] }));
    unmount();
    await open("/workspaces/w/bases/b/tabellen/t", 404);
    expect(fetched).toHaveBeenCalledWith("/api/v1/bases/b?fields=id");
    expect(offered()).toEqual(["Eins"]);
    expect(sessionStorage.length).toBe(0);
  });

  it("offers what was not sent in a lost channel, and nothing of another one", async () => {
    draftOf("a", "one").write("Eins");
    draftOf("a", "two").write("Zwei");
    await open("/workspaces/w/chat/one", 404);
    expect(heading()).toBe("Nicht mehr verfügbar");
    expect(offered()).toEqual(["Eins"]);
    expect(draftOf("a", "two").read()).toBe("Zwei");
    cleanup();
    // A foreign one looks like one that never was.
    await open("/workspaces/w/chat/three", 404);
    expect(heading()).toBe("Nicht gefunden");
    expect(offered()).toEqual([]);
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

  it.each([
    ["loads a place that was restored", [], 1],
    ["keeps the texts all the same", [{ label: "Titel", text: "Eins" }], 0],
  ])("%s", async (_, texts, times) => {
    const sources: EventTarget[] = [];
    vi.stubGlobal(
      "EventSource",
      class extends EventTarget {
        constructor() {
          super();
          sources.push(this);
        }
        close() {}
      },
    );
    const reload = vi
      .spyOn(window.location, "reload")
      .mockImplementation(() => {});
    sessionStorage.setItem("buketz.unsent:lost:a", JSON.stringify(texts));
    await open("/workspaces/w/bases/b/tabellen/t", 404);
    const send = (type: string, data: object) =>
      sources.at(-1)?.dispatchEvent(
        new MessageEvent(type, {
          data: JSON.stringify(data),
          lastEventId: "c",
        }),
      );
    send("cursor", {});
    await act(() => new Promise((done) => setTimeout(done, QUIET_MS + 50)));
    expect(reload).not.toHaveBeenCalled();
    send("change", {
      type: "base",
      id: "b",
      baseId: "b",
      kind: "access_gained",
    });
    await act(() => new Promise((done) => setTimeout(done, QUIET_MS + 50)));
    expect(reload).toHaveBeenCalledTimes(times);
    expect(offered()).toHaveLength(texts.length);
    reload.mockRestore();
  });

  it("goes on to the address where the texts are awaited", async () => {
    const replace = vi
      .spyOn(window.location, "replace")
      .mockImplementation(() => {});
    sessionStorage.setItem(
      "buketz.unsent:lost:a",
      JSON.stringify([{ label: "Kommentar", text: "Eins" }]),
    );
    const awaited =
      "http://qatlas-one.test/workspaces/w/aufgaben?gruppe=status";
    sessionStorage.setItem("buketz.unsent:lost-at:a", awaited);
    await open("/workspaces/w/projekte/p/aufgaben/one", 404);
    expect(replace).toHaveBeenCalledExactlyOnceWith(awaited);
    expect(offered()).toEqual([]);
    cleanup();
    replace.mockRestore();
    // This address, which has no page any more, either.
    sessionStorage.setItem("buketz.unsent:lost-at:a", window.location.href);
    await open("/workspaces/w/aufgaben", 404);
    expect(offered()).toEqual(["Eins"]);
    expect(sessionStorage.length).toBe(0);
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

  it("offers what was written in the description of the lost task and not stored", async () => {
    const change = {
      accountId: "a",
      pageId: "tasks/one",
      updates: [],
      round: 1,
    };
    await writeChange({ ...change, id: "1", text: "Mein Satz" });
    await writeChange({ ...change, id: "2", accountId: "b", text: "Fremd" });
    await open("/workspaces/w/projekte/p/aufgaben/one", 500);
    expect(offered()).toEqual([]);
    cleanup();
    await open("/workspaces/w/projekte/p/aufgaben/one", 200);
    await waitFor(() => expect(offered()).toEqual(["Mein Satz"]));
    expect(await readChanges("a", "tasks/one")).toEqual([]);
    expect(await readChanges("b", "tasks/one")).toHaveLength(1);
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
