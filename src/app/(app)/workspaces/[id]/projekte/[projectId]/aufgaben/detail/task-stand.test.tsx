// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeChange } from "@/app/_ui/local-changes";
import { RescuedTextSheet } from "@/app/_ui/rescued-text";
import { Sheet } from "@/app/_ui/sheet";
import { dropUnsent } from "@/app/_ui/use-save";
import type { Control } from "../values";
import { CommentList } from "./comment-list";
import { TaskStand, TornStand } from "./task-stand";
import { TitleEditor } from "./title-editor";

const server = vi.hoisted(() => ({
  restore: vi.fn(),
  add: vi.fn(),
  save: vi.fn(),
}));
vi.mock("../../einstellungen/papierkorb/actions", () => ({
  restoreTaskAction: server.restore,
}));
vi.mock("../actions", () => ({ saveValueAction: server.save }));
// The comment field stays the text field that it is without the editor.
vi.mock("@/app/_ui/editor/markdown-editor", () => ({
  MarkdownEditor: () => null,
}));
vi.mock("../comment-actions", () => ({
  addCommentAction: server.add,
  changeCommentAction: vi.fn(),
  deleteCommentAction: vi.fn(),
  olderCommentsAction: vi.fn(),
}));
vi.mock("@/app/(app)/hinweise/actions", () => ({ markReadAction: vi.fn() }));

afterEach(() => {
  cleanup();
  dropUnsent();
  vi.resetAllMocks();
});

const controls: Control[] = [{ name: "title", label: "Titel", kind: "line" }];

function Task({ children }: { children?: ReactNode }) {
  return (
    <>
      <h2>Titel von anderen</h2>
      <CommentList
        accountId="a"
        target={{ workspaceId: "w", projectId: "p", taskId: "t" }}
        first={{ items: [], next: null }}
        canComment
        draft="d"
      />
      {children}
    </>
  );
}
function Missing(): never {
  throw new Error("404");
}
const stand = (
  trash: { version: number } | null | "found",
  children?: ReactNode,
) => (
  <TaskStand
    accountId="a"
    projectId="p"
    taskId="t"
    found={trash === "found"}
    controls={trash === "found" ? controls : []}
    trash={trash === "found" ? null : trash}
  >
    {trash === "found" ? <Task>{children}</Task> : <Missing />}
  </TaskStand>
);
const comment = () =>
  screen.getByLabelText<HTMLTextAreaElement>("Neuer Kommentar");
const write = (value: string) => {
  comment().focus();
  fireEvent.change(comment(), { target: { value } });
};

describe("TaskStand", () => {
  it("says in a sheet that there is no task, and shows it once it is restored", () => {
    const place = { accountId: "a", projectId: "p", taskId: "t", controls: [] };
    const missing = (trash: { version: number } | null) => (
      <TaskStand {...place} found={false} trash={trash} isOver>
        {false}
      </TaskStand>
    );
    const { unmount } = render(missing(null));
    expect(screen.getByRole("alert").textContent).toBe("Nicht mehr verfügbar");
    unmount();

    const { rerender } = render(missing({ version: 4 }));
    expect(screen.getByText("Diese Aufgabe wurde gelöscht.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Wiederherstellen" }),
    ).toBeTruthy();
    rerender(missing(null));
    expect(screen.getByRole("alert").textContent).toBe("Nicht mehr verfügbar");
    rerender(stand("found"));
    expect(
      screen.getByRole("heading", { name: "Titel von anderen" }),
    ).toBeTruthy();
    expect(screen.queryByText("Diese Aufgabe wurde gelöscht.")).toBeNull();
  });

  it("keeps the last whole state when the deletion comes in the middle of a refresh", () => {
    const { rerender } = render(stand("found"));
    write("Halb fertig");
    const place = { accountId: "a", projectId: "p", taskId: "t" };
    rerender(
      <TaskStand {...place} found controls={controls} trash={null}>
        <h2>Titel von anderen</h2>
        <TornStand />
      </TaskStand>,
    );
    expect(comment().value).toBe("Halb fertig");
    rerender(stand({ version: 4 }));
    expect(comment().closest("fieldset")!.disabled).toBe(true);
    rerender(stand("found"));
    expect(comment().value).toBe("Halb fertig");
  });

  it("keeps a deleted task to read, and brings it back with what was entered", async () => {
    const { rerender } = render(stand("found"));
    const heading = screen.getByRole("heading", { name: "Titel von anderen" });
    write("Halb fertig");
    rerender(stand({ version: 4 }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Diese Aufgabe wurde gelöscht.",
    );
    expect(heading.isConnected).toBe(true);
    expect(comment().closest("fieldset")!.disabled).toBe(true);
    const kept = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Kommentar",
    });
    expect([kept.value, kept.readOnly]).toEqual(["Halb fertig", true]);
    expect(kept.closest("fieldset")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Gelöschte Aufgabe" }),
    );

    server.restore.mockResolvedValue({ status: "restored", gone: ["t"] });
    fireEvent.click(screen.getByRole("button", { name: "Wiederherstellen" }));
    await act(async () => {});
    const form = server.restore.mock.calls[0]![1] as FormData;
    expect([form.get("projectId"), form.get("taskId")]).toEqual(["p", "t"]);
    expect(form.get("version")).toBe("4");
    rerender(stand("found"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(comment().value).toBe("Halb fertig");
    expect(comment().closest("fieldset")!.disabled).toBe(false);
    expect(document.activeElement).toBe(comment());
    expect(server.add).not.toHaveBeenCalled();
  });

  it("says why it cannot be restored, also without an answer", async () => {
    const { rerender } = render(stand("found"));
    rerender(stand({ version: 4 }));
    server.restore.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fireEvent.click(screen.getByRole("button", { name: "Wiederherstellen" }));
    expect(await screen.findByText(/Keine Antwort/)).toBeTruthy();
    server.restore.mockResolvedValueOnce({
      status: "refused",
      message: "Geht nicht.",
      gone: [],
    });
    fireEvent.click(screen.getByRole("button", { name: "Wiederherstellen" }));
    expect(await screen.findByText("Geht nicht.")).toBeTruthy();
  });

  it("closes an open sheet, whose buttons would be disabled", () => {
    const onClose = vi.fn();
    const sheet = (
      <Sheet title="Aufgabe löschen" onClose={onClose}>
        Sicher?
      </Sheet>
    );
    const { rerender } = render(stand("found", sheet));
    expect(onClose).not.toHaveBeenCalled();
    rerender(stand({ version: 4 }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("leaves nothing but the own text once the task is out of reach, from either state", async () => {
    for (const before of ["found", { version: 4 }] as const) {
      const { rerender, unmount } = render(stand("found"));
      const data = document.createElement("script");
      data.type = "text/plain";
      data.textContent = 'self.__next_f.push([1,"Titel von anderen"])';
      document.body.append(data);
      write("Halb fertig");
      rerender(stand(before));
      rerender(stand(null));
      expect(
        screen.getByRole("heading", { name: "Nicht mehr verfügbar" }),
      ).toBeTruthy();
      expect(document.body.textContent).not.toContain("Titel von anderen");
      expect(
        screen
          .getAllByRole<HTMLTextAreaElement>("textbox")
          .map(({ value }) => value),
      ).toEqual(["Halb fertig"]);
      expect(sessionStorage.length).toBe(0);
      expect(document.querySelector("script")).toBeNull();
      unmount();
    }
    render(stand("found"));
    expect(comment().value).toBe("");
  });

  it("offers what was not stored of the description only once the task is lost", async () => {
    await writeChange({
      id: "1",
      accountId: "a",
      pageId: "tasks/t",
      updates: [],
      text: "Mein Satz",
      round: 1,
    });
    const page = (trash: Parameters<typeof stand>[0]) => (
      <>
        <RescuedTextSheet />
        {stand(trash)}
      </>
    );
    const { rerender } = render(page("found"));
    rerender(page({ version: 4 }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByLabelText("Dein Text")).toBeNull();
    rerender(page(null));
    const own = await screen.findByLabelText<HTMLTextAreaElement>("Dein Text");
    expect(own.value).toBe("Mein Satz");
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    fireEvent.click(screen.getByRole("button", { name: "Text verwerfen" }));
  });

  it("offers what was entered once the right to change it ends, until it is back", () => {
    const place = { accountId: "a", projectId: "p", taskId: "t" };
    const task = {
      ...place,
      workspaceId: "w",
      version: 1,
      values: { title: ["Alt"] },
    };
    const allowed = (canEdit: boolean, canComment: boolean) => (
      <TaskStand
        {...place}
        found
        canEdit={canEdit}
        controls={controls}
        trash={null}
      >
        {canEdit && <TitleEditor task={task} control={controls[0]!} />}
        <CommentList
          accountId="a"
          target={{ workspaceId: "w", projectId: "p", taskId: "t" }}
          first={{ items: [], next: null }}
          canComment={canComment}
          draft="d"
        />
      </TaskStand>
    );
    const boxes = () =>
      screen
        .getAllByRole<HTMLTextAreaElement>("textbox")
        .map(({ value, readOnly }) => [value, readOnly]);
    const notices = () =>
      screen.queryAllByRole("alert").map(({ textContent }) => textContent);

    const { rerender, unmount } = render(allowed(true, true));
    rerender(allowed(false, false));
    expect(notices()).toEqual([]);
    rerender(allowed(true, true));
    write("Halb fertig");
    fireEvent.click(document.querySelector('[data-tip="Titel ändern"]')!);
    fireEvent.change(screen.getByLabelText("Titel"), {
      target: { value: "Neu" },
    });

    rerender(allowed(false, true));
    expect(notices()).toEqual([expect.stringMatching(/nicht mehr bearbeiten/)]);
    expect(boxes()).toEqual([
      ["Neu", true],
      ["Halb fertig", false],
    ]);
    rerender(allowed(false, false));
    expect(notices()).toHaveLength(2);
    expect(boxes()).toEqual([
      ["Neu", true],
      ["Halb fertig", true],
    ]);

    unmount();
    const again = render(allowed(false, false));
    expect(notices()).toHaveLength(2);
    again.rerender(allowed(true, true));
    expect(notices()).toEqual([]);
    expect(boxes()).toEqual([
      ["Neu", false],
      ["Halb fertig", false],
    ]);
    expect([server.save, server.add].flatMap(({ mock }) => mock.calls)).toEqual(
      [],
    );
  });

  it("does not hold up the 404 of a task that was not open", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(stand({ version: 4 }))).toThrow("404");
    expect(() => render(stand(null))).toThrow("404");
  });
});
