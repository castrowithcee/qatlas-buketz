// @vitest-environment happy-dom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { EmbeddedApp } from "@/app/(base-app)/workspaces/[id]/apps/[appId]/einbettung/request";
import type { OpenAppBlock } from "@/lib/apps";
import type { Change } from "../../follow-changes";
import { dropUnsent, useSave } from "../../use-save";
import { pageInputsKey } from "../inputs";
import { nextRound } from "../round";
import { fields, NAME, pageOf, viewOf, wine } from "../test-app";
import { EmbeddedAppView } from "./app-view";
import { LiveAppsInHtml } from "./live-apps";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/seite",
  useSearchParams: () => new URLSearchParams(),
}));
type Follower = {
  concerns: (change: Partial<Change>) => boolean;
  refresh: () => void;
};
const followers = vi.hoisted(() => new Set<object>());
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges(follower: Follower) {
    followers.add(follower);
    return { refreshed() {}, stop: () => followers.delete(follower) };
  },
}));

configure({ asyncUtilTimeout: 10_000 });

const APP = "00000000-0000-4000-8000-0000000000a1";
const text = (id: string, said: string): OpenAppBlock => ({
  ...{ id, x: 0, y: 0, w: 12, h: 1 },
  ...{ type: "text", text: said },
});
const today = pageOf([text("t1", "Willkommen im Lager")], {
  id: "start0000001",
});
const wines = pageOf(
  [
    viewOf("table", { fields: [NAME] }, { id: "weine0000001" }),
    text("t2", "Nur auf der zweiten Seite"),
  ],
  { id: "seite0000002", name: "Weine" },
);
/** What the route answers, null when the account may not open the app. */
let app: EmbeddedApp | null;
let asked: string[];
const opened = (pages = [today, wines]): EmbeddedApp => ({
  app: {
    ...{ id: APP, workspaceId: "w", name: "Lager", description: "" },
    ...{ icon: "warehouse", color: null, canEdit: false, timeZone: "UTC" },
    ...{ pages, fields },
  } as EmbeddedApp["app"],
  address: "lager",
  account: { id: "me", name: "Jana" },
});

beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
});
beforeEach(() => {
  app = opened();
  asked = [];
  vi.stubGlobal("fetch", async (input: string) => {
    asked.push(input);
    if (input.endsWith("/einbettung")) {
      return app
        ? Response.json(app)
        : Response.json({ error: "not_found" }, { status: 404 });
    }
    if (input.endsWith(`/apps/${APP}`)) {
      return new Response(null, { status: app ? 200 : 404 });
    }
    return Response.json({
      data: [wine(1), wine(2)],
      next_cursor: null,
      count: 2,
    });
  });
});
afterEach(() => {
  cleanup();
  dropUnsent();
  router.push.mockReset();
  router.refresh.mockReset();
  vi.unstubAllGlobals();
});

const onHidden = vi.fn();
const block = (props: Partial<Parameters<typeof EmbeddedAppView>[0]> = {}) => (
  <EmbeddedAppView
    workspaceId="w"
    appId={APP}
    name="App"
    round={0}
    onHidden={onHidden}
    {...props}
  />
);
const openLink = () => screen.getByRole("link", { name: "App „Lager“ öffnen" });
const ofApp = () => asked.filter((path) => path.endsWith("/einbettung"));

describe("an app in its block", () => {
  it("shows its first page and changes to another one without another address", async () => {
    render(block());
    expect(await screen.findByText("Willkommen im Lager")).toBeTruthy();
    expect(screen.getByRole("group", { name: "App: Lager" })).toBeTruthy();
    expect(openLink().getAttribute("href")).toBe("/a/lager/start0000001");
    const before = window.location.href;
    const pages = screen.getByRole("navigation", { name: "Seiten der App" });
    fireEvent.click(within(pages).getByRole("button", { name: "Weine" }));
    expect(screen.getByText("Nur auf der zweiten Seite")).toBeTruthy();
    expect(screen.queryByText("Willkommen im Lager")).toBeNull();
    expect(openLink().getAttribute("href")).toBe("/a/lager/seite0000002");
    expect(window.location.href).toBe(before);
    expect(router.push).not.toHaveBeenCalled();
    expect(ofApp()).toHaveLength(1);
  });

  it("begins with the page of the block, and with the first one where the reader does not get that", async () => {
    const { rerender } = render(block({ startId: wines.id }));
    expect(await screen.findByText("Nur auf der zweiten Seite")).toBeTruthy();
    app = opened([today]);
    rerender(block({ startId: wines.id, round: 1 }));
    expect(await screen.findByText("Willkommen im Lager")).toBeTruthy();
    // Not a word about there being another one.
    expect(document.body.innerHTML).not.toContain(wines.id);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("lets only an author choose which page comes first", async () => {
    const setStart = vi.fn();
    const { rerender } = render(block({ setStart }));
    await screen.findByText("Willkommen im Lager");
    const menu = () =>
      screen.queryByRole("button", { name: "App „Lager“ auf dieser Seite" });
    fireEvent.click(menu()!);
    const item = (name: string) =>
      screen.getByRole("menuitemradio", { name, hidden: true });
    expect(item("Heute").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(item("Weine"));
    expect(setStart).toHaveBeenCalledWith(wines.id);
    rerender(block({ setStart, isPageLocked: true }));
    expect(menu()).toBeNull();
    rerender(block());
    expect(menu()).toBeNull();
  });

  it("says nothing of an app that the reader may not open, also when it was shown before", async () => {
    const { rerender, container } = render(block());
    await screen.findByText("Willkommen im Lager");
    app = null;
    rerender(block({ round: 1 }));
    expect(await screen.findByText("App: Keine Berechtigung")).toBeTruthy();
    expect(container.innerHTML).not.toContain("Lager");
    expect(container.innerHTML).not.toContain(APP);
    await waitFor(() => expect(onHidden).toHaveBeenCalled());
    app = opened();
    act(() => void nextRound());
    expect(await screen.findByText("Willkommen im Lager")).toBeTruthy();
  });

  it("offers another try when it does not load, and says when it shows nothing", async () => {
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    render(block());
    const retry = await screen.findByRole("button", { name: /^Erneut/ });
    vi.stubGlobal("fetch", answer);
    app = opened([]);
    fireEvent.click(retry);
    expect(await screen.findByText("Noch keine Seiten")).toBeTruthy();
  });
});

describe("the apps in the HTML of a page", () => {
  let near: () => void;
  beforeEach(() => {
    const seen: ((entries: object[]) => void)[] = [];
    near = () =>
      act(() => seen.forEach((tell) => tell([{ isIntersecting: true }])));
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(tell: (entries: object[]) => void) {
          seen.push(tell);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  const page = (html: string) => (
    <div>
      <div
        className="page-content"
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <LiveAppsInHtml workspaceId="w" accountId="me" isWaiting={false} />
    </div>
  );
  const figure = `<figure data-block="app" data-app="${APP}" data-start="${wines.id}"><p>App: <a href="/a/lager">Lager</a></p></figure>`;
  const hidden = "<p data-block=app>App: Keine Berechtigung</p>";
  const tell = (change: Partial<Change>) =>
    act(() => {
      for (const it of [...followers] as Follower[]) {
        if (it.concerns({ kind: "upsert", ...change })) it.refresh();
      }
    });

  it("load once they come near, and follow what happens to the app", async () => {
    const { rerender } = render(page(figure));
    expect(asked).toHaveLength(0);
    expect(screen.getByRole("group", { name: "App: Lager" })).toBeTruthy();
    near();
    await screen.findByText("Nur auf der zweiten Seite");
    expect(ofApp()).toHaveLength(1);
    tell({ type: "base_app", id: "other" });
    expect(ofApp()).toHaveLength(1);
    tell({ type: "base_app", id: APP });
    await waitFor(() => expect(ofApp()).toHaveLength(2));

    router.refresh.mockReset();
    tell({ type: "base", id: "b", kind: "access_lost" });
    expect(router.refresh).toHaveBeenCalledTimes(1);
    rerender(page(hidden));
    await waitFor(() => expect(screen.queryByRole("group")).toBeNull());
    tell({ type: "base", id: "b", kind: "access_gained" });
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });

  it("ask nothing of a page without any", () => {
    render(page("<p>Text</p>"));
    tell({ type: "base", id: "b", kind: "access_lost" });
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("each keep the page that is open there when the same app stands twice", async () => {
    render(page(figure + figure));
    near();
    await waitFor(() =>
      expect(screen.getAllByText("Nur auf der zweiten Seite")).toHaveLength(2),
    );
    const [first, second] = screen.getAllByRole("group", {
      name: "App: Lager",
    });
    fireEvent.click(within(first!).getByRole("button", { name: "Heute" }));
    expect(within(first!).getByText("Willkommen im Lager")).toBeTruthy();
    expect(within(second!).getByText("Nur auf der zweiten Seite")).toBeTruthy();
  });

  it("offer what was entered in one that is lost", async () => {
    const { result, unmount } = renderHook(() =>
      useSave<Record<string, string[]>>({
        key: `${pageInputsKey("me", APP, wines.id)}block:entry:field.f`,
        value: { f: ["Vorher"] },
        version: 0,
        send: () => new Promise<never>(() => {}),
      }),
    );
    act(() => result.current.edit({ f: ["Mein Text"] }));
    unmount();
    const { rerender } = render(page(figure));
    near();
    await screen.findByText("Nur auf der zweiten Seite");
    expect(screen.queryByRole("dialog")).toBeNull();
    app = null;
    act(() => void nextRound());
    const sheet = await screen.findByRole("dialog", {
      name: "Nicht gespeicherter Text",
    });
    expect(within(sheet).getByRole<HTMLTextAreaElement>("textbox").value).toBe(
      "Mein Text",
    );
    // Also once the page itself has it hidden.
    rerender(page(hidden));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});
