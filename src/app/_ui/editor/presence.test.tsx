// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  absolutePositionToRelativePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import { AgentMarks, MARK_MS } from "./agent-marks";
import { People } from "./people";
import { createPresence } from "./presence";
import { remoteCursorsPlugin } from "./remote-cursors";
import { closeEditors, openEditor, p } from "./test-editor";

afterEach(() => {
  cleanup();
  closeEditors();
  vi.useRealTimers();
});

/** Puts the state of another connection into the awareness, as the provider does. */
function join(awareness: Awareness, clientId: number, state: object) {
  awareness.getStates().set(clientId, state as Record<string, unknown>);
  const changed = { added: [clientId], updated: [], removed: [] };
  awareness.emit("change", [changed, "test"]);
}
const user = (key: string) => ({ user: { key, color: "blue" }, cursor: null });

describe("presence", () => {
  it("tells apart who has no name, and forgets names", () => {
    const awareness = new Awareness(new Y.Doc());
    const presence = createPresence(awareness);
    const names = () => presence.getPeople().map((it) => it.name);
    join(awareness, 1, user("a"));
    join(awareness, 2, user("b"));
    expect(names()).toEqual(["Person 1", "Person 2"]);

    const tell = (replace: boolean, of: object) =>
      presence.receive(JSON.stringify({ type: "names", replace, names: of }));
    tell(false, { a: "Anna" });
    expect(names()).toEqual(["Anna", "Person 2"]);
    tell(true, {});
    expect(names()).toEqual(["Person 1", "Person 2"]);
    awareness.destroy();
  });

  it("sets a guest apart from a member of the same name", () => {
    const awareness = new Awareness(new Y.Doc());
    const presence = createPresence(awareness);
    join(awareness, 1, user("a"));
    join(awareness, 2, { user: { ...user("b").user, kind: "guest" } });
    presence.receive(
      JSON.stringify({ type: "names", replace: true, names: { b: "Anna" } }),
    );
    render(<People presence={presence} />);
    expect(screen.getAllByRole("listitem").map((it) => it.textContent)).toEqual(
      ["Person 1", "GastAnna"],
    );
    screen.getByText("Gast");
    screen.getByText("Anna");
    awareness.destroy();
  });

  it("sets the own state anew, so that the service takes it over", () => {
    const awareness = new Awareness(new Y.Doc());
    const updated = vi.fn();
    awareness.on("update", updated);
    createPresence(awareness).announce();
    expect(updated).toHaveBeenCalledOnce();
    awareness.destroy();
  });

  it("draws the cursor of another without changing the page", async () => {
    const { doc, editor, view, element, undo, outline } = openEditor([
      p("Anfang"),
    ]);
    const awareness = new Awareness(doc);
    const presence = createPresence(awareness);
    editor.registerPlugin(remoteCursorsPlugin(presence));
    const before = view.state.selection.toJSON();
    const changed = vi.fn();
    doc.on("update", changed);
    const sync = ySyncPluginKey.getState(view.state)!;
    const position = (pos: number) =>
      absolutePositionToRelativePosition(pos, sync.type, sync.binding.mapping);
    join(awareness, 1, {
      ...user("a"),
      cursor: { anchor: position(2), head: position(4) },
    });

    await vi.waitFor(() =>
      expect(element.querySelector(".remote-cursor")).not.toBeNull(),
    );
    expect(element.querySelector(".remote-selection")!.textContent).toBe("nf");
    expect(view.dom.textContent).toBe("Anfang");
    expect(view.state.selection.toJSON()).toEqual(before);
    expect(changed).not.toHaveBeenCalled();
    undo();
    expect(outline()).toBe('p("Anfang")');
    awareness.destroy();
  });

  it("marks what an agent changed, for a while", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame"],
    });
    const { editor, element } = openEditor([p("Anfang", "a".repeat(12))]);
    const awareness = new Awareness(new Y.Doc());
    const presence = createPresence(awareness);
    render(
      <AgentMarks
        editor={editor}
        presence={presence}
        area={{ current: element }}
      />,
    );
    const by = { tokenName: "Nachtlauf", name: "Anna" };
    const blocks = ["a".repeat(12)];
    const tell = (who: object | null) =>
      act(async () => {
        presence.receive(JSON.stringify({ type: "agent", blocks, by: who }));
      });
    await tell(by);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(screen.getByText("Agent ‚Nachtlauf‘ für Anna")).toBeDefined();
    await act(() => vi.advanceTimersByTimeAsync(MARK_MS));
    expect(screen.queryByText("Agent ‚Nachtlauf‘ für Anna")).toBeNull();

    await tell(null);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(screen.getByText("Agent")).toBeDefined();
    awareness.destroy();
  });
});
