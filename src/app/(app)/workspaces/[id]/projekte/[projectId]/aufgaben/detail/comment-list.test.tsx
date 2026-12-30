// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  act,
  within,
} from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dropUnsent } from "@/app/_ui/use-save";
import { findMentions } from "@/lib/notifications/mentions";
import { findPeopleAction } from "@/app/_ui/people-actions";
import { addCommentAction, changeCommentAction } from "../comment-actions";
import { commentItem, type CommentItem } from "@/app/_ui/comments/comment-data";
import { CommentList } from "./comment-list";
import { ItemDeleted } from "@/app/_ui/item-deleted";
import { useOlder } from "@/app/_ui/use-older";
import { renderHook } from "@testing-library/react";

vi.mock("../comment-actions", () => ({
  addCommentAction: vi.fn(async () => ({
    status: "refused",
    message: "Nein.",
    entered: { body: "x", draft: "d" },
  })),
  changeCommentAction: vi.fn(),
  deleteCommentAction: vi.fn(),
  olderCommentsAction: vi.fn(),
}));
vi.mock("@/app/_ui/editor/actions", () => ({
  loadTaskTitlesAction: vi.fn(async () => []),
}));
vi.mock("@/app/_ui/people-actions", () => ({
  findPeopleAction: vi.fn(async () => ({ items: [], next: null })),
}));
vi.mock("../../einstellungen/papierkorb/actions", () => ({
  restoreTaskAction: vi.fn(),
}));
vi.mock("@/app/(app)/hinweise/actions", () => ({ markReadAction: vi.fn() }));

afterEach(() => {
  cleanup();
  dropUnsent();
  vi.clearAllMocks();
});
vi.setConfig({ testTimeout: 60_000 });

const item: CommentItem = {
  id: "c1",
  author: {
    type: "agent",
    tokenName: "Bot",
    account: { id: "a", name: "Ada" },
  },
  body: "<script>alert(1)</script>\n\n[x](javascript:alert(1)) ![i](https://e.test/p.png) **fett**",
  mentions: {},
  time: "1.1.27",
  createdAt: "2027-01-01T00:00:00.000Z",
  edited: true,
  version: 2,
  editable: false,
  deletable: false,
};
const show = (canComment: boolean, shown = item) =>
  render(
    <CommentList
      accountId="a"
      target={{ workspaceId: "w", projectId: "p", taskId: "t" }}
      first={{ items: [shown], next: null }}
      canComment={canComment}
      draft="d0"
    />,
  );
/** The editor has the same name once it is loaded. */
const field = () =>
  screen.getByLabelText<HTMLTextAreaElement>(/Neuer Kommentar/, {
    selector: "textarea",
  });

describe("CommentList", () => {
  it("names token and account, cleans the Markdown and offers a reader no input", () => {
    const { container } = show(false);
    expect(screen.getByText("Agent ‚Bot‘ für Ada")).toBeTruthy();
    expect(screen.getByText("bearbeitet")).toBeTruthy();
    expect(container.querySelector("script, img, textarea, form")).toBeNull();
    expect(container.innerHTML).not.toContain("javascript:");
    expect(container.querySelector("strong")?.textContent).toBe("fett");
  });

  it("marks an imported comment, which is not even the importer's own", () => {
    const author = {
      type: "import" as const,
      name: "Mia <b>",
      importedBy: {
        type: "account" as const,
        tokenName: null,
        account: { id: "a", name: "Ada" },
      },
    };
    const imported = (rights: { comment: boolean; manage: boolean }) =>
      commentItem({ accountId: "a" }, rights, {
        id: "c2",
        author,
        body: "Text",
        createdAt: "2020-01-01T00:00:00.000Z",
        editedAt: null,
        deletedAt: null,
        version: 1,
      });
    const own = imported({ comment: true, manage: false });
    expect([own.editable, own.deletable]).toEqual([false, false]);
    const managed = imported({ comment: true, manage: true });
    expect([managed.editable, managed.deletable]).toEqual([false, true]);
    show(false, own);
    expect(screen.getByText("Mia <b>")).toBeTruthy();
    expect(screen.getByText("importiert durch Ada")).toBeTruthy();
  });

  it("keeps an unsent comment after closing and after a refusal", async () => {
    const first = show(true);
    fireEvent.change(field(), { target: { value: "Entwurf" } });
    first.unmount();
    show(true);
    expect(field().value).toBe("Entwurf");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Senden" }));
    });
    expect(field().value).toBe("Entwurf");
    expect(screen.getByText("Nein.")).toBeTruthy();
  });

  it("keeps the form apart from the list, pinned, with a draft after the right is lost", () => {
    const { container, unmount } = show(true);
    const form = container.querySelector("form[data-pinned]")!;
    expect(form.parentElement).toBe(container);
    fireEvent.change(field(), { target: { value: "Bleibt" } });
    unmount();
    show(false);
    expect(screen.queryByLabelText(/Neuer Kommentar/)).toBeNull();
    expect(screen.getByText(/nicht mehr kommentieren/)).toBeTruthy();
    expect(screen.getByDisplayValue("Bleibt")).toBeTruthy();
  });
});

const anna = { id: "0b8f4c1e-6d0a-4a55-9b1c-2f6f3f0f8a01", name: "Anna B" };
const mention = `[@Anna B](qatlas-one:account/${anna.id})`;
type Written = HTMLElement & { editor: Editor };
/** The editor behind the input of this name, once it has taken the place of the text field. */
const editor = (name: string) =>
  vi.waitFor(
    () => {
      const found = screen.getByRole<Written>("textbox", { name });
      expect(found.editor).toBeTruthy();
      return found;
    },
    { timeout: 30_000 },
  );
const textareaIn = (element: HTMLElement) =>
  element.closest("form")!.querySelector("textarea")!;
const settle = () => act(() => new Promise((done) => setTimeout(done, 100)));
/** Behind the first piece of text that ends like this. */
function writeBehind({ editor }: Written, end: string, added: string) {
  let at = 0;
  editor.state.doc.descendants((node, pos) => {
    if (!at && node.isText && node.text!.endsWith(end))
      at = pos + node.nodeSize;
  });
  act(() => void editor.commands.insertContentAt(at, added));
}

describe("CommentList with the editor", () => {
  const body = `* eins  mit   Lücken\n* zwei\n\nHallo ${mention} <b>roh</b>`;
  const mine = { ...item, body, editable: true };

  it("opens a comment in the editor only to edit it, and keeps what nobody changed", async () => {
    show(true, mine);
    await editor("Neuer Kommentar");
    expect(document.querySelectorAll(".ProseMirror")).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Kommentar bearbeiten" }),
    );
    const written = await editor("Kommentar");
    await settle();
    expect(document.activeElement).toBe(written);
    expect(written.textContent).toContain("Hallo @Anna B");
    expect(written.textContent).not.toContain("qatlas-one");
    expect(textareaIn(written).value).toBe(body);
    expect(sessionStorage.length).toBe(0);

    writeBehind(written, "zwei", " drei");
    const changed = body.replace("zwei", "zwei drei");
    expect(textareaIn(written).value).toBe(changed);
    expect(findMentions(changed)).toEqual([anna.id]);
    await settle();
    // The same editor still, one that is begun anew would have lost the cursor.
    expect(screen.getByRole("textbox", { name: "Kommentar" })).toBe(written);

    writeBehind(written, "Hallo ", "du ");
    const again = textareaIn(written).value;
    expect(again).toContain(`Hallo du ${mention}`);
    expect(findMentions(again)).toEqual([anna.id]);

    vi.mocked(changeCommentAction).mockResolvedValue({
      status: "saved",
      value: { body: again },
      version: 3,
      item: { ...mine, body: again, version: 3 },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    });
    const form = vi.mocked(changeCommentAction).mock.calls[0]![1];
    expect([form.get("body"), form.get("base")]).toEqual([again, body]);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Kommentar bearbeiten" }),
    );
  });

  it("sends a comment written in the editor and is empty and usable again", async () => {
    vi.mocked(addCommentAction).mockResolvedValue({
      status: "saved",
      value: { body: "", draft: "" },
      version: 1,
    });
    show(true);
    const written = await editor("Neuer Kommentar");
    await settle();
    expect(sessionStorage.length).toBe(0);
    act(() => void written.editor.commands.insertContent("Fertig"));
    expect(sessionStorage.length).toBe(1);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Senden" }));
    });
    const form = vi.mocked(addCommentAction).mock.calls[0]![1];
    expect([form.get("body"), form.get("draft")]).toEqual([
      "Fertig",
      expect.stringContaining("-"),
    ]);
    const next = await editor("Neuer Kommentar");
    await settle();
    expect(next.textContent).toBe("");
    expect(next.getAttribute("contenteditable")).toBe("true");
  });

  it("offers people after @ in the editor and writes the mention", async () => {
    vi.mocked(findPeopleAction).mockResolvedValue({
      items: [{ ...anna, email: null, groups: [], external: false }],
      next: null,
    });
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <CommentList
          accountId="a"
          target={{ workspaceId: "w", projectId: "p", taskId: "t" }}
          first={{ items: [], next: null }}
          canComment
          draft="d0"
        />
      </div>,
    );
    const written = await editor("Neuer Kommentar");
    await settle();
    act(() => written.focus());
    const type = (text: string) =>
      act(async () => {
        written.editor.commands.insertContent(text);
        await new Promise((done) => setTimeout(done, 250));
      });
    await type("Hallo @Ann");
    const list = screen.getByRole("listbox", { name: "Personen erwähnen" });
    expect(written.getAttribute("aria-controls")).toBe(list.id);
    expect(written.getAttribute("aria-activedescendant")).toBe(
      within(list).getByRole("option").id,
    );
    fireEvent.keyDown(written, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(written.hasAttribute("aria-controls")).toBe(false);
    expect(outer).not.toHaveBeenCalled();

    await type(" @Ann");
    fireEvent.keyDown(written, { key: "Enter" });
    await settle();
    expect(screen.queryByRole("listbox")).toBeNull();
    const value = textareaIn(written).value;
    expect(value).toBe(`Hallo @Ann ${mention}`);
    expect(findMentions(value)).toEqual([anna.id]);
    expect(written.querySelector("a")?.textContent).toBe("@Anna B");
  });

  it("takes no input while the task is deleted", async () => {
    const list = (deleted: boolean) => (
      <ItemDeleted value={deleted}>
        <CommentList
          accountId="a"
          target={{ workspaceId: "w", projectId: "p", taskId: "t" }}
          first={{ items: [], next: null }}
          canComment
          draft="d0"
        />
      </ItemDeleted>
    );
    const { rerender } = render(list(false));
    const written = await editor("Neuer Kommentar");
    rerender(list(true));
    expect(written.getAttribute("contenteditable")).toBe("false");
  });
});

describe("useOlder", () => {
  it("keeps older items across a newer first page without doubles", async () => {
    const page = (ids: string[], next: string | null) => ({
      items: ids.map((id) => ({ id })),
      next,
    });
    const load = vi.fn(async () => page(["b", "a"], null));
    const { result, rerender } = renderHook((first) => useOlder(first, load), {
      initialProps: page(["d", "c"], "c"),
    });
    await act(() => result.current.loadOlder());
    expect(load).toHaveBeenCalledWith("c");
    rerender(page(["e", "d"], "d"));
    expect(result.current.items.map(({ id }) => id).join("")).toBe("edcba");
    expect(result.current.more).toBe(false);
  });
});
