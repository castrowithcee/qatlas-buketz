// @vitest-environment happy-dom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { renderWithTexts } from "@/i18n/test-texts";
import {
  startTransition,
  use,
  useLayoutEffect,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTENT_ID } from "../content-id";
import type { NavWorkspace } from "../nav-entries";
import { typedAhead } from "../search/typed-ahead";
import { TabNav } from "../tab-nav";
import { knownAs } from "./known-task";
import { navigationStarts } from "./navigation";
import { useOpening } from "./opening";
import { PageLoading } from "./page-loading";
import { LoadingSpot } from "./spot";

const W = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const Q = "33333333-3333-4333-8333-333333333333";
const project = (id: string) => `/workspaces/${W}/projekte/${id}`;

const address = vi.hoisted(() => ({ pathname: "" }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => address.pathname,
  useRouter: () => router,
}));

/** The stream of changes, connected from the start. */
class FakeSource extends EventTarget {
  static last: FakeSource;
  constructor() {
    super();
    FakeSource.last = this;
    queueMicrotask(() => this.send("cursor"));
  }
  close() {}
  send(type: string, data: object = {}) {
    this.dispatchEvent(
      new MessageEvent(type, { data: JSON.stringify(data), lastEventId: "c" }),
    );
  }
}

const workspaces = [
  { id: W, projects: [{ id: Q, name: "Neubau", archived: false }] },
] as unknown as NavWorkspace[];

type Shown = { path: string; text: string; task?: string };
type Answer = { resolve: (page: Shown) => void };
let setPage: Dispatch<SetStateAction<Shown | Promise<Shown>>>;

const taken: (string | undefined)[] = [];
function Page({ path, text, task }: Shown) {
  useLayoutEffect(() => void taken.push(typedAhead(path)?.text), [path]);
  return (
    <>
      <main>{text}</main>
      {task && (
        <dialog open data-open-as="popup">
          <header>
            <button data-edge-back>Close</button>
          </header>
          <p>{task}</p>
        </dialog>
      )}
    </>
  );
}

/** Stands for the sheet of a task, which is told what is opening. */
function Ahead() {
  const opening = useOpening();
  return (
    opening && (
      <aside>
        {opening.known?.title}
        <button onClick={opening.giveUp}>Give up</button>
      </aside>
    )
  );
}

/** Like the router of Next.js: it holds its state above everything and waits for the next one in a transition. */
function App() {
  const [state, setState] = useState<Shown | Promise<Shown>>({
    path: project(P),
    text: "Old page",
  });
  // eslint-disable-next-line react-hooks/globals
  setPage = setState;
  const page = state instanceof Promise ? use(state) : state;
  return (
    <div id={CONTENT_ID}>
      <PageLoading
        address={page.path}
        accountId="account"
        workspaceId={W}
        workspaces={workspaces}
      >
        <TabNav
          label="Areas"
          items={["", "/dateien"].map((area) => ({
            title: area || "/",
            href: project(P) + area,
          }))}
        />
        <LoadingSpot level="place" />
        <Page {...page} />
        <Ahead />
        <input />
      </PageLoading>
    </div>
  );
}

function go(path: string, type = "push"): Answer {
  const { promise, resolve } = Promise.withResolvers<Shown>();
  startTransition(() => {
    navigationStarts(path, type);
    setPage(promise);
  });
  return { resolve };
}

const form = () => document.querySelector("[data-loading-spot] > div");
const main = () => document.querySelector("main")!.textContent;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const level = () => form()?.parentElement?.nextElementSibling?.tagName;

beforeEach(() => {
  // Here the scheduler of React has to work as it does in a browser.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  vi.stubGlobal("EventSource", FakeSource);
  address.pathname = project(P);
  renderWithTexts(<App />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  router.push.mockClear();
  router.replace.mockClear();
});

it("shows the form until the answer is there, with the name that the sidebar knows", async () => {
  await waitFor(() => expect(main()).toBe("Old page"));
  const { resolve } = go(project(Q));
  await waitFor(() => expect(form()).not.toBeNull());
  expect(form()!.textContent).toContain("Neubau");
  expect(form()!.hasAttribute("inert")).toBe(true);
  expect(document.querySelector("[aria-live]")!.textContent).toBe(
    "Seite wird geladen",
  );
  // Still there, with everything it holds.
  expect(main()).toBe("Old page");
  resolve({ path: project(Q), text: "New page" });
  await waitFor(() => expect(main()).toBe("New page"));
  expect(form()).toBeNull();
  expect(document.querySelector("[aria-live]")!.textContent).toBe("");
});

it("tells no name that the sidebar does not list", async () => {
  await waitFor(() => expect(main()).toBe("Old page"));
  const hidden = "55555555-5555-4555-8555-555555555555";
  go(project(hidden));
  await waitFor(() => expect(form()).not.toBeNull());
  expect(form()!.querySelector("h1")).toBeNull();
  expect(form()!.innerHTML).not.toContain("Symbol");
});

it("shows nothing when the page is there at once", async () => {
  await waitFor(() => expect(main()).toBe("Old page"));
  const seen: boolean[] = [];
  const watching = new MutationObserver(() => seen.push(form() !== null));
  watching.observe(document.body, { childList: true, subtree: true });
  go(project(Q)).resolve({ path: project(Q), text: "New page" });
  await waitFor(() => expect(main()).toBe("New page"));
  await pause(120);
  watching.disconnect();
  expect(seen).not.toContain(true);
  expect(form()).toBeNull();
});

it("follows a second click and ends with its page alone", async () => {
  await waitFor(() => expect(main()).toBe("Old page"));
  go(project(Q));
  await waitFor(() => expect(level()).toBe("NAV"));
  // The router drops the first answer for good.
  const { resolve } = go(`${project(P)}/dateien`);
  await waitFor(() => expect(level()).toBe("MAIN"));
  await waitFor(() =>
    expect(
      document.querySelector("nav [aria-current]")!.getAttribute("href"),
    ).toBe(`${project(P)}/dateien`),
  );
  resolve({ path: project(P), text: "Files" });
  await waitFor(() => expect(main()).toBe("Files"));
  expect(form()).toBeNull();
});

it("gives the old page back with its input when a navigation ends there", async () => {
  await waitFor(() => expect(main()).toBe("Old page"));
  const field = document.querySelector("input")!;
  field.value = "Draft";
  field.focus();
  const { resolve } = go(project(Q));
  await waitFor(() => expect(form()).not.toBeNull());
  // What a browser does to a field that is hidden.
  field.blur();
  resolve({ path: project(P), text: "Old page" });
  await waitFor(() => expect(form()).toBeNull());
  expect(document.querySelector("input")).toBe(field);
  expect(field.value).toBe("Draft");
  expect(document.activeElement).toBe(field);
});

it("leaves the field of the search in reach and hands over what it holds, to that page alone", async () => {
  await waitFor(() => expect(main()).toBe("Old page"));
  const before = document.querySelector("input")!;
  before.focus();
  const early = () => form()!.querySelector("input")!;
  const first = go("/suche");
  await waitFor(() => expect(form()).not.toBeNull());
  expect(early().closest("[inert], [aria-hidden]")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(early()));
  early().value = "wein";
  first.resolve({ path: "/suche", text: "Hits" });
  await waitFor(() => expect(main()).toBe("Hits"));
  expect(taken.at(-1)).toBe("wein");

  const second = go("/papierkorb");
  await waitFor(() => expect(form()).not.toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(early()));
  early().value = "bier";
  second.resolve({ path: project(P), text: "Old page" });
  await waitFor(() => expect(main()).toBe("Old page"));
  expect(taken.at(-1)).toBeUndefined();
  expect(typedAhead("/papierkorb")).toBeNull();
  expect(document.activeElement).toBe(before);
});

it("also works for going back, which React first tries to draw at once", async () => {
  await waitFor(() => expect(main()).toBe("Old page"));
  const { promise, resolve } = Promise.withResolvers<string>();
  const Late = { path: project(Q), text: promise as unknown as string };
  const back = () =>
    startTransition(() => {
      navigationStarts(project(Q));
      // Known already, and only its content is still on the way.
      setPage(Late);
    });
  window.addEventListener("popstate", back, { once: true });
  window.dispatchEvent(new PopStateEvent("popstate"));
  await waitFor(() => expect(form()).not.toBeNull());
  expect(main()).toBe("Old page");
  resolve("Former page");
  await waitFor(() => expect(main()).toBe("Former page"));
  expect(form()).toBeNull();
});

/** Leaves the first page for another one, which is shown then. */
async function leave() {
  await waitFor(() => expect(main()).toBe("Old page"));
  // The stream begins.
  await pause(0);
  go(project(Q)).resolve({ path: project(Q), text: "New page" });
  await waitFor(() => expect(main()).toBe("New page"));
}
const kept = () => document.querySelector("[data-kept-page]");

it("shows a page that was left as it was, until the answer is there", async () => {
  await leave();
  const { resolve } = go(project(P));
  await waitFor(() => expect(kept()).not.toBeNull());
  expect(kept()!.textContent).toBe("Old page");
  expect(kept()!.querySelector("main")!.closest("[inert]")).not.toBeNull();
  resolve({ path: project(P), text: "Changed page" });
  await waitFor(() => expect(main()).toBe("Changed page"));
  expect(form()).toBeNull();
});

it("takes the copy away when the account loses something meanwhile, and keeps nothing of that page", async () => {
  await leave();
  const first = go(project(P));
  await waitFor(() => expect(kept()).not.toBeNull());
  FakeSource.last.send("change", {
    type: "project",
    id: P,
    kind: "access_lost",
  });
  await waitFor(() => expect(kept()).toBeNull());
  expect(form()).not.toBeNull();
  first.resolve({ path: project(P), text: "Stale page" });
  await waitFor(() => expect(main()).toBe("Stale page"));
  go(project(Q)).resolve({ path: project(Q), text: "New page" });
  await waitFor(() => expect(main()).toBe("New page"));
  go(project(P));
  await waitFor(() => expect(form()).not.toBeNull());
  expect(kept()).toBeNull();
});

it("goes back to where the page was left, whatever the browser did before", async () => {
  await waitFor(() => expect(main()).toBe("Old page"));
  await pause(0);
  window.scrollTo(0, 700);
  window.dispatchEvent(new Event("scroll"));
  go(project(Q)).resolve({ path: project(Q), text: "New page" });
  await waitFor(() => expect(main()).toBe("New page"));
  window.scrollTo(0, 0);
  window.dispatchEvent(new Event("scroll"));
  const { resolve } = go(project(P), "traverse");
  await waitFor(() => expect(kept()).not.toBeNull());
  expect(kept()!.scrollTop).toBe(700);
  expect(window.scrollY).toBe(0);
  resolve({ path: project(P), text: "Old page" });
  await waitFor(() => expect(form()).toBeNull());
  expect(window.scrollY).toBe(700);
});

it("follows a link in the copy, and a task only once its view is there", async () => {
  await leave();
  const { resolve } = go(project(P));
  await waitFor(() => expect(kept()).not.toBeNull());
  const hit = (path: string) => {
    const link = document.createElement("a");
    link.href = path;
    vi.spyOn(document, "elementFromPoint").mockReturnValueOnce(link);
    fireEvent.click(kept()!);
  };
  hit("/workspaces/a/projekte");
  expect(router.push).toHaveBeenLastCalledWith("/workspaces/a/projekte");
  const task = `${project(P)}/aufgaben/${Q}`;
  hit(task);
  expect(router.push).toHaveBeenCalledTimes(1);
  resolve({ path: project(P), text: "Old page" });
  await waitFor(() =>
    expect(router.push).toHaveBeenLastCalledWith(task, { scroll: false }),
  );
});

describe("a task that was not open before", () => {
  const task = (id: string) => `${project(P)}/aufgaben/${id}`;
  const list = { path: project(P), text: "Old page" };
  const ahead = () => document.querySelector("aside");

  beforeEach(async () => {
    await waitFor(() => expect(main()).toBe("Old page"));
    const link = document.createElement("a");
    link.href = task(Q);
    link.dataset.knownTask = knownAs({ title: "Known" })["data-known-task"];
    document.querySelector("main")!.after(link);
  });

  it("is told with what its link knows until it is there", async () => {
    const { resolve } = go(task(Q));
    await waitFor(() => expect(ahead()?.textContent).toContain("Known"));
    expect(form()).toBeNull();
    resolve({ ...list, path: task(Q), task: "Arrived" });
    await waitFor(() =>
      expect(document.querySelector("dialog")?.textContent).toContain(
        "Arrived",
      ),
    );
    expect(ahead()).toBeNull();
  });

  it("is not told when it is there at once", async () => {
    const seen: boolean[] = [];
    const watching = new MutationObserver(() => seen.push(ahead() !== null));
    watching.observe(document.body, { childList: true, subtree: true });
    go(task(Q)).resolve({ ...list, path: task(Q), task: "Arrived" });
    await waitFor(() =>
      expect(document.querySelector("dialog")).not.toBeNull(),
    );
    await pause(120);
    watching.disconnect();
    expect(seen).not.toContain(true);
  });

  it("makes way for another one that is chosen meanwhile", async () => {
    go(task(Q));
    await waitFor(() => expect(ahead()?.textContent).toContain("Known"));
    go(task(P));
    await waitFor(() => expect(ahead()?.textContent).toBe("Give up"));
  });

  it("is given up without asking the server", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    go(task(Q));
    await waitFor(() => expect(ahead()).not.toBeNull());
    fireEvent.click(ahead()!.querySelector("button")!);
    await waitFor(() => expect(ahead()).toBeNull());
    expect(replaceState).toHaveBeenCalledExactlyOnceWith(
      null,
      "",
      window.location.href,
    );
    expect(router.replace).not.toHaveBeenCalled();
    replaceState.mockRestore();
  });

  it("goes together with the open one, and that one alone without it", async () => {
    go(task(P)).resolve({ ...list, path: task(P), task: "First" });
    await waitFor(() =>
      expect(document.querySelector("dialog")).not.toBeNull(),
    );
    go(task(Q));
    await waitFor(() => expect(ahead()).not.toBeNull());
    const { resolve } = go(project(P), "traverse");
    await pause(60);
    expect(ahead()).not.toBeNull();
    resolve(list);
    await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
    expect(ahead()).toBeNull();
  });
});

describe("a task over its view", () => {
  const task = `${project(P)}/aufgaben/${Q}`;
  const list = { path: project(P), text: "Old page" };
  const copy = () => document.querySelector("[data-kept-item]");

  async function closeTask() {
    await waitFor(() => expect(main()).toBe("Old page"));
    await pause(0);
    go(task).resolve({ ...list, path: task, task: "First" });
    await waitFor(() =>
      expect(document.querySelector("dialog")).not.toBeNull(),
    );
    go(project(P), "traverse").resolve(list);
    await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
  }

  it("is shown as it was left, and its copy goes once the real one is there", async () => {
    await closeTask();
    const field = document.querySelector("input")!;
    field.focus();
    const { resolve } = go(task);
    await waitFor(() => expect(copy()?.textContent).toContain("First"));
    expect(copy()!.querySelector("p")!.closest("[inert]")).not.toBeNull();
    expect(form()).toBeNull();
    expect(document.activeElement).toBe(field);
    resolve({ ...list, path: task, task: "Second" });
    await waitFor(() => expect(copy()).toBeNull());
    expect(document.querySelector("dialog")!.textContent).toContain("Second");
  });

  it("leads back to the view when it is closed before that", async () => {
    await closeTask();
    const closings = [
      () => fireEvent.keyDown(document.body, { key: "Escape" }),
      () => fireEvent.click(copy()!.querySelector("[data-edge-back]")!),
      () => fireEvent.click(copy()!),
    ];
    for (const [at, close] of closings.entries()) {
      go(task);
      await waitFor(() => expect(copy()).not.toBeNull());
      close();
      expect(router.replace).toHaveBeenCalledTimes(at + 1);
      expect(router.replace).toHaveBeenLastCalledWith(project(P), {
        scroll: false,
      });
      go(project(P)).resolve(list);
      await waitFor(() => expect(copy()).toBeNull());
    }
  });

  it("makes way for another one, whose own way closes both", async () => {
    await closeTask();
    const other = `${project(P)}/aufgaben/${P}`;
    go(other).resolve({ ...list, path: other, task: "Other" });
    await waitFor(() =>
      expect(document.querySelector("dialog")).not.toBeNull(),
    );
    const closed = vi.fn();
    document
      .querySelector("[data-edge-back]")!
      .addEventListener("click", closed);
    HTMLDialogElement.prototype.showModal ??= () => {};
    go(task);
    await waitFor(() => expect(copy()?.textContent).toContain("First"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(closed).toHaveBeenCalledOnce();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
