// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_WAIT_MS,
  OFFLINE_AFTER_MS,
  QUIET_MS,
  RETRY_MS,
  SILENCE_MS,
} from "./follow-changes";
import { FollowPages, LivePlace } from "./live-place";
import { addOpenPage, dismissText, offerText } from "./open-pages";
import { pagesChanged } from "./page-tree-store";

const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("./page-tree-store", () => ({ pagesChanged: vi.fn() }));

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
async function open(kind: "project" | "teamspace" = "project") {
  render(
    <LivePlace workspaceId="w" place={{ kind, id: "p" }}>
      Projektdaten
    </LivePlace>,
  );
  source().send("cursor", {}, "c1");
  await wait(QUIET_MS);
  router.refresh.mockClear();
  vi.mocked(pagesChanged).mockClear();
}

beforeEach(() => {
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
  vi.mocked(pagesChanged).mockReset();
});

describe("LivePlace", () => {
  it("reads the page again once the stream has begun", async () => {
    render(
      <LivePlace workspaceId="w" place={{ kind: "project", id: "p" }}>
        x
      </LivePlace>,
    );
    expect(source().url).toBe("/api/v1/workspaces/w/changes/stream");
    source().send("cursor", {}, "c1");
    await wait(QUIET_MS);
    expect(router.refresh).toHaveBeenCalledTimes(1);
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
      "Dein Zugriff auf diesen Teamspace ist entfallen.",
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
    source().send("expired", {}, "c5");
    expect(vi.mocked(pagesChanged).mock.calls).toEqual([["p"], ["t"], [null]]);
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
      screen.getByRole("dialog", { name: "Kein Zugriff mehr" }),
    ).toBeTruthy();
    expect(source().readyState).toBe(FakeSource.CLOSED);
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("offers text that a page of the lost place had not stored yet", async () => {
    const remove = addOpenPage({
      accountId: "a",
      placeId: "p",
      lose: () => offerText({ reason: "gone", text: "Mein Text" }),
      forget: async () => {},
    });
    await open();
    source().send(
      "change",
      change({ type: "project", id: "p", kind: "access_lost" }),
      "c2",
    );
    const text = screen.getByLabelText("Dein Text") as HTMLTextAreaElement;
    expect(text.value).toBe("Mein Text");
    expect(
      screen.getByRole("dialog", { name: "Kein Zugriff mehr" }),
    ).toBeTruthy();
    act(dismissText);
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
