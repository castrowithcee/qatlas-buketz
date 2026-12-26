// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppHit } from "@/lib/apps/on-page";
import type { LiveApp } from "../../apps/embed/live-apps";
import { LiveBlocks } from "../bases/live";
import { openAppPicker } from "../boards/open";
import { block, closeEditors, openEditor, p } from "../test-editor";
import type { LoadTitles } from "../titles";
import { AppSheet } from "./sheet";

beforeEach(() => {
  vi.useFakeTimers();
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
});
afterEach(() => {
  cleanup();
  closeEditors();
  vi.useRealTimers();
});
const wait = () => act(() => vi.advanceTimersByTimeAsync(500));

describe("an app on a page", () => {
  type Answer = Awaited<ReturnType<LoadTitles>>;
  const seen: Answer = [
    { kind: "app", id: "a1", title: "Lager", href: "/a/lager" },
  ];
  const open = async (load: LoadTitles, liveApps?: LiveBlocks<LiveApp>) => {
    const opened = openEditor(
      [block("app", "a", { app: "a1", start: "s1" }), p("Text")],
      load,
      undefined,
      undefined,
      undefined,
      { liveApps },
    );
    await wait();
    return opened;
  };

  it("has a place for its pages as long as the author may open it", async () => {
    let answer = seen;
    const apps = new LiveBlocks<LiveApp>();
    const { view } = await open(async () => answer, apps);
    const [shown] = apps.read();
    expect(shown).toMatchObject({ appId: "a1", startId: "s1", name: "Lager" });
    expect(view.dom.contains(shown!.element)).toBe(true);

    answer = [];
    apps.changed();
    await wait();
    expect(apps.read()).toEqual([]);
    expect(view.dom.contains(shown!.element)).toBe(false);
    expect(view.dom.querySelector("[data-block=app]")!.textContent).toBe(
      "App: Keine Berechtigung",
    );
    answer = seen;
    apps.changed();
    await wait();
    expect(apps.read()).toHaveLength(1);
  });

  it("is only named without a place for its pages", async () => {
    const { view } = await open(async () => seen);
    expect(view.dom.querySelector("[data-block=app]")!.textContent).toBe(
      "App: Lager",
    );
    expect(view.dom.querySelector("[data-live-app]")).toBeNull();
  });

  it("begins with another page in a step of its own, which undo takes back", async () => {
    const apps = new LiveBlocks<LiveApp>();
    const { outline, undo } = await open(async () => seen, apps);
    act(() => apps.read()[0]!.setStart!("s2"));
    expect(outline()).toBe('app[app=a1,start=s2]() p("Text")');
    expect(apps.read()[0]!.startId).toBe("s2");
    undo();
    expect(outline()).toBe('app[app=a1,start=s1]() p("Text")');
    expect(apps.read()[0]!.startId).toBe("s1");
  });

  it("keeps keys, the clipboard and dragging in the app apart from the text", async () => {
    const apps = new LiveBlocks<LiveApp>();
    const { page, view } = await open(async () => seen, apps);
    const { element } = apps.read()[0]!;
    element.innerHTML =
      "<div data-live-bar><b>Lager</b><button>Weine</button></div><input>";
    const before = page();
    const { selection } = view.state;
    const field = element.querySelector("input")!;
    for (const key of ["Backspace", "Delete", "Enter", "/", "x"]) {
      expect(fireEvent.keyDown(field, { key })).toBe(true);
    }
    for (const type of ["cut", "paste", "dragstart", "drop"]) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      expect(field.dispatchEvent(event), type).toBe(true);
    }
    fireEvent.mouseDown(element.querySelector("button")!);
    expect(page()).toEqual(before);
    expect(view.state.selection.eq(selection)).toBe(true);
  });
});

describe("AppSheet", () => {
  const hit = (title: string): AppHit => ({
    ...{ kind: "app", id: `id-${title}`, title, symbol: null },
  });
  async function open(hits: AppHit[]) {
    const opened = openEditor([p()]);
    const find = async (text: string) =>
      hits.filter(({ title }) => title.toLowerCase().includes(text));
    render(
      <AppSheet
        editor={opened.editor}
        source={{ blocks: new LiveBlocks<LiveApp>(), find }}
      />,
    );
    act(() => void opened.apply(openAppPicker));
    await wait();
    return opened;
  }

  it("puts an app into the page, all with the keyboard, and only its id", async () => {
    const editor = await open([hit("Kundenportal"), hit("Lager")]);
    const field = screen.getByRole("searchbox", { name: "App suchen" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "lag" } });
    await wait();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
    editor.type("x");
    expect(editor.outline()).toBe('app[app=id-Lager]() p("x")');
  });

  it("says when there is none that the author may open", async () => {
    await open([]);
    expect(
      screen.getByText("Noch keine Apps, die du öffnen darfst."),
    ).toBeTruthy();
  });
});
