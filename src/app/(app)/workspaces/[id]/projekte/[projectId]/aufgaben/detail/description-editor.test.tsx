// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { TestService } from "@/app/_ui/editor/test-service";
import { writeChange } from "@/app/_ui/local-changes";
import { forgetAccount, takeRescuedTexts } from "@/app/_ui/open-pages";
import { RescuedTextSheet } from "@/app/_ui/rescued-text";
import { Sheet } from "@/app/_ui/sheet";
import { dropUnsent } from "@/app/_ui/use-save";
import { COLLAB_CLOSE, collabTaskName } from "@/lib/pages/collab-protocol";
import { createTypes, FRAGMENT } from "@/lib/pages/collab/state";
import type { Control } from "../values";
import { Description } from "./description-editor";
import { ItemDeleted } from "@/app/_ui/item-deleted";
import { saveMark } from "@/app/_ui/test-save-mark";

const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/app/_ui/editor/actions", () => ({
  loadTitlesAction: async () => [],
  loadTaskTitlesAction: async () => [],
}));
vi.mock("@/lib/auth/client", () => ({
  authClient: {
    getSession: async () => ({ data: { user: { id: "anna" } }, error: null }),
  },
}));
vi.mock("../../einstellungen/papierkorb/actions", () => ({
  restoreTaskAction: vi.fn(),
}));
const server = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("../actions", () => ({ saveValueAction: server.save }));

vi.setConfig({ testTimeout: 30_000 });
const soon = (check: () => void) => waitFor(check, { timeout: 15_000 });

const control: Control = {
  name: "description",
  label: "Beschreibung (Markdown)",
  kind: "text",
};
let service: TestService;
const fetched = vi.fn();
beforeEach(() => {
  service = new TestService();
  const text = [{ type: "text", text: "Anfang" }];
  service.doc
    .getXmlFragment(FRAGMENT)
    .insert(0, createTypes([{ type: "paragraph", content: text }]));
  vi.stubGlobal("WebSocket", service.WebSocket);
  vi.stubGlobal("fetch", fetched);
});
afterEach(async () => {
  cleanup();
  // Ends the session, which would go on until everything is confirmed.
  await forgetAccount("anna");
  dropUnsent();
  takeRescuedTexts();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const show = (taskId: string, { canEdit = true, isDeleted = false } = {}) => (
  <>
    <RescuedTextSheet />
    <ItemDeleted value={isDeleted}>
      <Description
        accountId="anna"
        taskId={taskId}
        edit={
          canEdit
            ? {
                control,
                task: {
                  accountId: "anna",
                  workspaceId: "w",
                  projectId: "p",
                  taskId,
                  version: 1,
                  values: {
                    description: ["Anfang"],
                    "description.revision": ["3"],
                  },
                },
              }
            : null
        }
      >
        <p>Text vom Server</p>
      </Description>
    </ItemDeleted>
  </>
);
const findField = () => screen.queryByRole("textbox", { name: "Beschreibung" });
const field = () => {
  const found = findField();
  if (!found) throw new Error("no editor");
  return found as HTMLElement & { editor: Editor };
};
const write = (text: string) =>
  act(() => {
    const { editor } = field();
    editor.view.dispatch(editor.state.tr.insertText(text, 1));
  });
const stored = () => service.doc.getXmlFragment(FRAGMENT).toString();
const markdown = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: control.label });
const openMarkdown = () =>
  fireEvent.click(
    screen.getByRole("button", { name: "Als Markdown bearbeiten" }),
  );
const answer = (description: string, descriptionRevision: number) =>
  fetched.mockResolvedValue({
    ok: true,
    json: async () => ({ version: 1, description, descriptionRevision }),
  });

describe("Description", () => {
  it("only shows the text to a reader, and offers what was written before", async () => {
    await writeChange({
      id: "before",
      accountId: "anna",
      pageId: collabTaskName("reader"),
      updates: [Y.encodeStateAsUpdate(new Y.Doc())],
      text: "Von gestern",
      round: 1,
    });
    render(show("reader", { canEdit: false }));
    expect(screen.getByText("Text vom Server")).toBeTruthy();
    const own = await screen.findByLabelText<HTMLTextAreaElement>("Dein Text");
    expect(own.value).toBe("Von gestern");
    expect(service.received).toHaveLength(0);
    expect(findField()).toBeNull();
    expect(document.querySelector(".quiet-text")).toBeNull();
  });

  it("is written in at once and stored without a button", async () => {
    render(show("writer"));
    expect(screen.getByText("Text vom Server")).toBeTruthy();
    await soon(() => expect(field().textContent).toBe("Anfang"));
    expect(screen.queryByText("Text vom Server")).toBeNull();
    expect(field().closest(".quiet-text")).toBeTruthy();
    write("Mein ");
    await soon(() => expect(stored()).toContain("Mein Anfang"));
    await soon(() => expect(saveMark("confirmed")).toBeTruthy());
    expect(server.save).not.toHaveBeenCalled();
  });

  it("changes the Markdown that is stored now, based on its revision", async () => {
    render(show("markdown"));
    await soon(() => expect(field()).toBeTruthy());
    answer("Neuer\r\nAnfang", 7);
    openMarkdown();
    await soon(() => expect(markdown().value).toBe("Neuer\nAnfang"));
    expect(fetched.mock.calls[0]![0]).toBe(
      "/api/v1/tasks/markdown?fields=version,description,descriptionRevision",
    );
    expect(findField()).toBeNull();
    await soon(() => expect(service.sockets.size).toBe(0));

    fireEvent.change(markdown(), { target: { value: "Neuer\nAnfang!" } });
    let answerSave: (answer: object) => void = () => {};
    server.save.mockReturnValue(
      new Promise((resolve) => (answerSave = resolve)),
    );
    const saved = {
      status: "saved",
      value: {
        description: ["Neuer\nAnfang!"],
        "description.revision": ["8"],
      },
      version: 2,
    };
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await soon(() => expect(server.save).toHaveBeenCalledOnce());
    expect(markdown().closest("fieldset")!.disabled).toBe(true);
    const form = server.save.mock.calls[0]![1] as FormData;
    expect(form.get("description")).toBe("Neuer\nAnfang!");
    expect(JSON.parse(String(form.get("base")))).toEqual({
      description: ["Neuer\nAnfang"],
      "description.revision": ["7"],
    });
    await act(async () => answerSave(saved));
    await soon(() => expect(field()).toBeTruthy());

    // Not what was saved here before, although the page is still the old one.
    fetched.mockResolvedValue({
      ok: true,
      json: async () => ({
        version: 2,
        description: "Von anderen",
        descriptionRevision: 9,
      }),
    });
    openMarkdown();
    await soon(() => expect(markdown().value).toBe("Von anderen"));
  });

  it("does not leave the editor before everything is stored", async () => {
    render(show("unsaved"));
    await soon(() => expect(field()).toBeTruthy());
    service.isStoring = false;
    write("Mein ");
    openMarkdown();
    expect(screen.getByRole("alert").textContent).toContain(
      "noch nicht gespeichert",
    );
    expect(field().textContent).toBe("Mein Anfang");
    expect(fetched).not.toHaveBeenCalled();
  });

  it("keeps the Markdown that was not sent when it is opened again", async () => {
    const first = render(show("draft"));
    await soon(() => expect(field()).toBeTruthy());
    answer("Anfang", 3);
    openMarkdown();
    await soon(() => expect(markdown().value).toBe("Anfang"));
    fireEvent.change(markdown(), { target: { value: "Entwurf" } });
    first.unmount();
    render(show("draft"));
    expect(markdown().value).toBe("Entwurf");
    expect(findField()).toBeNull();
    // As it was before is nothing to be saved.
    fireEvent.change(markdown(), { target: { value: "Anfang" } });
    fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }));
    await soon(() => expect(field()).toBeTruthy());
  });

  it("holds the text of a deleted task and stores it once it is back", async () => {
    const { rerender } = render(show("deleted"));
    await soon(() => expect(field()).toBeTruthy());
    service.isStoring = false;
    write("Mein ");
    act(() => service.close(COLLAB_CLOSE.notFound));
    await soon(() => expect(router.refresh).toHaveBeenCalled());
    rerender(show("deleted", { isDeleted: true }));
    expect(field().textContent).toBe("Mein Anfang");
    expect(field().getAttribute("contenteditable")).toBe("false");
    expect(screen.getByText(/geht nicht verloren/)).toBeTruthy();

    service.isStoring = true;
    rerender(show("deleted"));
    await soon(() => expect(stored()).toContain("Mein Anfang"));
    await soon(() => expect(saveMark("confirmed")).toBeTruthy());
    expect(field().getAttribute("contenteditable")).toBe("true");
  });

  it("offers the text when the right to edit is gone", async () => {
    const { rerender } = render(show("lost"));
    await soon(() => expect(field()).toBeTruthy());
    service.isStoring = false;
    write("Verloren ");
    act(() => service.authorize("readonly"));
    await soon(() => expect(router.refresh).toHaveBeenCalled());
    expect(screen.queryByLabelText("Dein Text")).toBeNull();
    rerender(show("lost", { canEdit: false }));
    const own = await screen.findByLabelText<HTMLTextAreaElement>("Dein Text");
    expect(own.value).toBe("Verloren ");
    expect(screen.getByText(/diese Aufgabe nicht mehr/)).toBeTruthy();
    expect(screen.getByText("Text vom Server")).toBeTruthy();
    expect(screen.getByText(/nur noch lesen/)).toBeTruthy();
    expect(findField()).toBeNull();
  });

  it("closes the menu of the editor, and not the sheet around it, with Escape", async () => {
    const onClose = vi.fn();
    render(
      <Sheet title="Aufgabe" onClose={onClose}>
        {show("escape")}
      </Sheet>,
    );
    await soon(() => expect(field()).toBeTruthy());
    const { editor } = field();
    act(() => {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      editor.view.dispatch(editor.state.tr.insertText(" "));
      editor.view.dispatch(editor.state.tr.insertText("/"));
    });
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
