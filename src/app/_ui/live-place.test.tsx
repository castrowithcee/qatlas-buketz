// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { startTransition, use, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  leavePlace,
  MAX_WAIT_MS,
  OFFLINE_AFTER_MS,
  QUIET_MS,
  RETRY_MS,
  SILENCE_MS,
} from "./follow-changes";
import { FollowPages, IsRefreshing, LivePlace } from "./live-place";
import { addOpenPage, offerText } from "./open-pages";
import { pagesChanged } from "./page-tree-store";
import { dropUnsent, taskKey, useSave } from "./use-save";

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("./page-tree-store", () => ({
  pagesChanged: vi.fn(),
}));

class FakeSource extends EventTarget {
  static CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    super();
    FakeSource.all.push(this);
  }
  close() {
    this.readyState = 2;
  }
  send(type: string, data: object, lastEventId = "") {
    act(() => {
      this.dispatchEvent(
        new MessageEvent(type, { data: JSON.stringify(data), lastEventId }),
      );
    });
  }
  fail(readyState: number) {
    this.readyState = readyState;
    act(() => this.onerror!());
  }
}

/** What the next load of the page finds for the account. */
const handedOver = () =>
  JSON.parse(sessionStorage.getItem("buketz.unsent:lost:a") ?? "null");
const source = () => FakeSource.all.at(-1)!;
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const change = (over: object = {}) => ({
  type: "task",
  id: "t",
  projectId: "p",
  kind: "upsert",
  version: 2,
  ...over,
});
function visibility(state: "hidden" | "visible") {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

/** An open stream that has already caught up with the loading of the page. */
async function open(
  kind: "project" | "teamspace" = "project",
  content?: ReactNode,
) {
  render(
    <LivePlace accountId="a" workspaceId="w" place={{ kind, id: "p" }}>
      Projektdaten
      {content}
    </LivePlace>,
  );
  source().send("cursor", {}, "c1");
  await wait(QUIET_MS);
  router.refresh.mockClear();
  vi.mocked(pagesChanged).mockClear();
}

const reload = vi.fn();
beforeEach(() => {
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeSource);
  FakeSource.all = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  router.refresh.mockReset();
  reload.mockReset();
  dropUnsent();
  vi.mocked(pagesChanged).mockReset();
});

describe("a link in the text of a page", () => {
  const show = async (href: string, more: object = {}) => {
    router.push.mockClear();
    await open(
      "project",
      <div className="page-content">
        <a href={href} {...more}>
          <span>Ziel</span>
        </a>
      </div>,
    );
    return screen.getByText("Ziel");
  };

  beforeEach(() => {
    // Otherwise happy-dom loads the address before the click arrives at the document.
    const { happyDOM } = window as unknown as {
      happyDOM: { settings: { navigation: object } };
    };
    Object.assign(happyDOM.settings.navigation, {
      disableMainFrameNavigation: true,
      disableFallbackToSetURL: true,
    });
  });

  /** Whether the browser would follow it. */
  const isFollowed = (link: Element, init: object = {}) =>
    fireEvent.click(link, init);

  it("stays within the app, also while the page is read again", async () => {
    const link = await show("/workspaces/w/projekte/p/boards/b?x=1");
    expect(isFollowed(link)).toBe(false);
    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      "/workspaces/w/projekte/p/boards/b?x=1",
    );
    for (const key of ["ctrlKey", "metaKey", "shiftKey"]) {
      expect(isFollowed(link, { [key]: true })).toBe(true);
    }
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it("does not follow it where the text is written, but does beside that text", async () => {
    router.push.mockClear();
    await open(
      "project",
      <div
        className="page-content"
        contentEditable
        suppressContentEditableWarning
      >
        <a {...{ href: "/workspaces/w/projekte/p" }}>Im Text</a>
        <div contentEditable={false}>
          <a {...{ href: "/workspaces/w/projekte/p/boards/b" }}>Öffnen</a>
        </div>
      </div>,
    );
    fireEvent.click(screen.getByText("Im Text"));
    expect(router.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Öffnen"));
    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      "/workspaces/w/projekte/p/boards/b",
    );
  });

  it.each([
    ["https://elsewhere.test/workspaces/w", {}],
    ["/api/v1/files/f/content", {}],
    ["/workspaces/w/projekte/p/dokumentation/d#b1", {}],
    ["/workspaces/w/projekte/p", { target: "_blank" }],
  ])("is left to the browser: %s", async (href, more) => {
    expect(isFollowed(await show(href, more))).toBe(true);
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe("LivePlace", () => {
  it("follows the whole workspace for what its page shows", async () => {
    render(
      <LivePlace
        accountId="a"
        workspaceId="w"
        concerns={({ type }) => type === "project"}
      >
        x
      </LivePlace>,
    );
    source().send("cursor", {}, "c1");
    await wait(QUIET_MS);
    router.refresh.mockClear();
    source().send("change", change(), "c2");
    await wait(QUIET_MS);
    expect(router.refresh).not.toHaveBeenCalled();
    source().send(
      "change",
      change({ type: "project", id: "p", kind: "access_lost" }),
      "c3",
    );
    await wait(QUIET_MS);
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("reads the page again once the stream has begun", async () => {
    render(
      <LivePlace
        accountId="a"
        workspaceId="w"
        place={{ kind: "project", id: "p" }}
      >
        x
      </LivePlace>,
    );
    expect(source().url).toBe("/api/v1/workspaces/w/changes/stream");
    source().send("cursor", {}, "c1");
    await wait(QUIET_MS);
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("tells what it shows while the page is being read again", async () => {
    let isRefreshing = { current: false };
    function Content() {
      isRefreshing = use(IsRefreshing);
      return null;
    }
    await open("project", <Content />);
    expect(isRefreshing.current).toBe(false);
    let end = () => {};
    router.refresh.mockImplementation(() => {
      const { promise, resolve } = Promise.withResolvers<void>();
      end = resolve;
      startTransition(() => promise);
    });
    source().send("change", change(), "c2");
    await wait(QUIET_MS);
    expect(isRefreshing.current).toBe(true);
    await act(async () => end());
    expect(isRefreshing.current).toBe(false);
  });

  it("follows the tasks of the team in a project of a personal area", async () => {
    render(
      <LivePlace
        accountId="a"
        workspaceId="w"
        place={{ kind: "project", id: "p", inPersonalArea: true }}
      >
        x
      </LivePlace>,
    );
    source().send("cursor", {}, "c1");
    await wait(QUIET_MS);
    for (const [change_, count] of [
      [{ type: "task_comment", projectId: "team" }, 1],
      [{ type: "project", projectId: "team", kind: "access_lost" }, 1],
      [{ type: "project_section", projectId: "team" }, 0],
    ] as const) {
      router.refresh.mockClear();
      source().send("change", change(change_), "c2");
      await wait(QUIET_MS);
      expect(router.refresh).toHaveBeenCalledTimes(count);
    }
  });

  it("makes one refresh of many changes, and keeps refreshing under load", async () => {
    await open();
    for (let i = 0; i < 5; i++) source().send("change", change(), `c${i}`);
    await wait(QUIET_MS);
    expect(router.refresh).toHaveBeenCalledTimes(1);

    router.refresh.mockClear();
    for (let t = 0; t < 2 * MAX_WAIT_MS; t += 100) {
      source().send("change", change(), "c9");
      await wait(100);
    }
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });

  it("takes changes of the project and of the workspace, no others", async () => {
    await open();
    source().send("change", change({ projectId: "other" }), "c2");
    source().send("change", change({ type: "page", projectId: null }), "c3");
    source().send(
      "change",
      change({ type: "teamspace", projectId: null, teamspaceId: "t" }),
      "c3t",
    );
    source().send(
      "change",
      change({ type: "base_table", projectId: null, baseId: "b" }),
      "c3b",
    );
    await wait(MAX_WAIT_MS);
    expect(router.refresh).not.toHaveBeenCalled();
    source().send(
      "change",
      change({ type: "statuses", projectId: null }),
      "c4",
    );
    await wait(QUIET_MS);
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("follows an open teamspace the same way", async () => {
    await open("teamspace");
    const own = { projectId: null, teamspaceId: "p" };
    source().send("change", change({ projectId: "other" }), "c2");
    await wait(MAX_WAIT_MS);
    expect(router.refresh).not.toHaveBeenCalled();
    source().send("change", change({ type: "page", ...own }), "c3");
    await wait(QUIET_MS);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    source().send(
      "change",
      change({ type: "teamspace", id: "p", kind: "access_lost", ...own }),
      "c4",
    );
    expect(screen.getByRole("dialog").textContent).toContain(
      "Nicht mehr verfügbar",
    );
  });

  it("tells the page trees of changed pages, also of other places", async () => {
    await open();
    source().send("change", change(), "c2");
    expect(pagesChanged).not.toHaveBeenCalled();
    source().send("change", change({ type: "page", projectId: "p" }), "c3");
    source().send(
      "change",
      change({ type: "page", projectId: null, teamspaceId: "t" }),
      "c4",
    );
    // Trees show the symbol of a page, but not that of the place.
    source().send("change", change({ type: "symbol", id: "s" }), "c5");
    source().send("change", change({ type: "symbol", id: "p" }), "c6");
    source().send("expired", {}, "c7");
    expect(vi.mocked(pagesChanged).mock.calls).toEqual([
      ["p"],
      ["t"],
      ["p"],
      [null],
    ]);
  });

  it("closes in a hidden tab and continues from the last cursor", async () => {
    await open();
    source().send("cursor", {}, "c7");
    const first = source();
    visibility("hidden");
    expect(first.readyState).toBe(FakeSource.CLOSED);
    visibility("visible");
    expect(source().url).toBe("/api/v1/workspaces/w/changes/stream?after=c7");
  });

  it("shows a lasting interruption only, and tries again after the browser gave up", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 500 }));
    await open();
    source().fail(0);
    await wait(OFFLINE_AFTER_MS - 1);
    expect(screen.queryByText(/Keine Verbindung/)).toBeNull();
    await wait(1);
    expect(screen.getByRole("status").textContent).toMatch(/Keine Verbindung/);

    source().fail(FakeSource.CLOSED);
    await wait(RETRY_MS);
    expect(FakeSource.all).toHaveLength(2);
    source().send("cursor", {}, "c2");
    expect(screen.queryByText(/Keine Verbindung/)).toBeNull();
  });

  it("stays usable over the limit and tries again with growing pauses", async () => {
    await open();
    const full = () => source().send("end", { reason: "too_many_streams" });
    full();
    expect(source().readyState).toBe(FakeSource.CLOSED);
    for (const pause of [RETRY_MS, 2 * RETRY_MS, 4 * RETRY_MS]) {
      const known = FakeSource.all.length;
      await wait(pause - 1);
      expect(FakeSource.all).toHaveLength(known);
      await wait(1);
      expect(FakeSource.all).toHaveLength(known + 1);
      full();
    }
    expect(screen.getByText(/Projektdaten/)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/Keine Verbindung/);

    visibility("hidden");
    visibility("visible");
    expect(source().url).toMatch(/after=c1$/);
    expect(source().readyState).not.toBe(FakeSource.CLOSED);
    source().send("change", change(), "c2");
    await wait(QUIET_MS);
    expect(screen.queryByText(/Keine Verbindung/)).toBeNull();
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("opens anew after a long silence", async () => {
    await open();
    await wait(SILENCE_MS);
    expect(FakeSource.all).toHaveLength(2);
    expect(source().url).toMatch(/after=c1$/);
  });

  it.each([
    ["the project", change({ type: "project", id: "p", kind: "access_lost" })],
    [
      "the workspace",
      change({
        type: "workspace",
        id: "w",
        projectId: null,
        kind: "access_lost",
      }),
    ],
  ])("removes the data after losing %s", async (_, lost) => {
    await open();
    source().send("change", change(), "c2");
    source().send("change", lost, "c3");
    await wait(MAX_WAIT_MS);
    expect(screen.queryByText("Projektdaten")).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Nicht mehr verfügbar" }),
    ).toBeTruthy();
    expect(source().readyState).toBe(FakeSource.CLOSED);
    expect(router.refresh).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("offers what was written in the lost project once, without the texts of others", async () => {
    const Input = ({ project, name }: { project: string; name: string }) => {
      const save = useSave({
        key: taskKey("a", project, "t") + name,
        value: { [name]: ["Text von anderen"] },
        version: 1,
        send: () => new Promise<never>(() => {}),
      });
      return (
        <input
          aria-label={`${project} ${name}`}
          value={save.value[name]![0]}
          onChange={({ target }) => save.edit({ [name]: [target.value] })}
        />
      );
    };
    await open(
      "project",
      <>
        <Input project="p" name="description" />
        <Input project="p" name="field.1" />
        <Input project="other" name="title" />
      </>,
    );
    const enter = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    enter("p description", "Text von anderen und mir");
    enter("p field.1", "Ganz neu");
    enter("other title", "Bleibt");
    source().send(
      "change",
      change({ type: "project", id: "p", kind: "access_lost" }),
      "c2",
    );
    const shown = screen
      .getAllByRole<HTMLTextAreaElement>("textbox")
      .map(({ value }) => value);
    expect(shown).toEqual(["und mir", "Ganz neu"]);
    expect(document.body.textContent).not.toContain("Text von anderen");
    await wait(0);
    expect(reload).toHaveBeenCalledOnce();
    expect(JSON.stringify(sessionStorage)).not.toContain(
      "Text von anderen und",
    );
    expect(handedOver()).toEqual([
      { label: "Beschreibung", text: "und mir" },
      { label: "Angabe", text: "Ganz neu" },
    ]);
    expect(Object.keys(sessionStorage).sort()).toEqual([
      "buketz.unsent:a:project:other:task:t:title",
      "buketz.unsent:lost:a",
    ]);
  });

  it("offers text that a page of the lost place had not stored yet", async () => {
    let clear = () => {};
    const remove = addOpenPage({
      accountId: "a",
      placeId: "p",
      name: "page",
      lose() {
        offerText({ reason: "gone", text: "Mein Text" });
        return new Promise((resolve) => (clear = resolve));
      },
      isOnlyHere: () => false,
      forget: async () => {},
    });
    await open();
    source().send(
      "change",
      change({ type: "project", id: "p", kind: "access_lost" }),
      "c2",
    );
    const text = screen.getByLabelText<HTMLTextAreaElement>("Seite");
    expect(text.value).toBe("Mein Text");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    // The load would keep the text from being removed from the device.
    await wait(0);
    expect(reload).not.toHaveBeenCalled();
    expect(handedOver()).toBeNull();
    act(() => offerText({ reason: "gone", text: "Von gestern" }));
    clear();
    await wait(0);
    expect(reload).toHaveBeenCalledOnce();
    expect(handedOver()).toEqual([
      { label: "Seite", text: "Mein Text" },
      { label: "Seite", text: "Von gestern" },
    ]);
    remove();
  });

  it("offers the sign-in after signing out", async () => {
    await open();
    source().send("end", { reason: "unauthenticated" });
    expect(
      screen.getByRole("link", { name: "Zur Anmeldung" }).getAttribute("href"),
    ).toBe("/anmelden");
    expect(source().readyState).toBe(FakeSource.CLOSED);
  });

  it("asks why the browser gave up and notices an expired session", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 401 }));
    await open();
    source().fail(FakeSource.CLOSED);
    await wait(RETRY_MS);
    expect(screen.getByRole("link", { name: "Zur Anmeldung" })).toBeTruthy();
    expect(FakeSource.all).toHaveLength(1);
  });
});

describe("the parts of a tab", () => {
  it("share one stream, which outlives a lost project and ends with the last part", async () => {
    const sidebar = render(<FollowPages workspaceId="w" />);
    await open();
    expect(FakeSource.all).toHaveLength(1);
    source().send("change", change(), "c2");
    await wait(QUIET_MS);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    source().send(
      "change",
      change({ type: "project", id: "p", kind: "access_lost" }),
      "c3",
    );
    expect(source().readyState).not.toBe(FakeSource.CLOSED);
    sidebar.unmount();
    expect(source().readyState).toBe(FakeSource.CLOSED);
  });

  it("read again what may be older than the stream when they come later", async () => {
    render(<FollowPages workspaceId="w" />);
    source().send("cursor", {}, "c1");
    render(
      <LivePlace
        accountId="a"
        workspaceId="w"
        place={{ kind: "project", id: "p" }}
      >
        x
      </LivePlace>,
    );
    await wait(QUIET_MS);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(FakeSource.all).toHaveLength(1);
  });
});

describe("FollowPages", () => {
  it("follows the pages only, and stops with the sidebar entry", async () => {
    const { unmount } = render(<FollowPages workspaceId="w" />);
    source().send("cursor", {}, "c1");
    source().send(
      "change",
      change({ type: "page", projectId: null, teamspaceId: "t" }),
      "c2",
    );
    await wait(MAX_WAIT_MS);
    expect(vi.mocked(pagesChanged).mock.calls).toEqual([[null], ["t"]]);
    expect(router.refresh).not.toHaveBeenCalled();
    unmount();
    expect(source().readyState).toBe(FakeSource.CLOSED);
  });
});

describe("a place that this tab deletes itself", () => {
  const lost = change({ type: "project", id: "p", kind: "access_lost" });
  it("is no surprise when the tab goes elsewhere", async () => {
    await open();
    const settle = leavePlace("p");
    source().send("change", lost, "c2");
    settle(true);
    await wait(QUIET_MS);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    cleanup();
    await wait(60_000);
    await open();
    source().send("change", lost, "c4");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("counts as lost when the deletion was refused", async () => {
    await open();
    const settle = leavePlace("p");
    source().send("change", lost, "c2");
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => settle(false));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});
