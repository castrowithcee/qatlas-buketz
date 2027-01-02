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
import type { XmlElement, XmlText } from "yjs";
import { COLLAB_CLOSE } from "@/lib/pages/collab-protocol";
import { createTypes, FRAGMENT } from "@/lib/pages/collab/state";
import { TestService } from "./editor/test-service";
import { EditablePage } from "./editable-page";
import type { Lock } from "./lock-people";
import { dismissText } from "./open-pages";
import { OutlineMargin } from "./page-outline-margin";
import { OutlineProvider } from "./page-outline-source";
import { RescuedTextSheet } from "./rescued-text";
import { SignOutButton } from "./sign-out-button";
import { saveMark } from "@/app/_ui/test-save-mark";
import { WithFrameTexts } from "../../../tests/intl";

const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const FILE = "00000000-0000-4000-8000-000000000001";
const shared = vi.hoisted(() => ({
  loadSharedTitlesAction: vi.fn(
    async (pageId: string, targets: { kind: string; id: string }[]) =>
      targets.map((target) => ({
        ...target,
        title: "plan.png",
        content: `/api/v1/shared-pages/${pageId}/files/${target.id}/content`,
      })),
  ),
  loadSharedFileStatesAction: vi.fn(async () => []),
}));
vi.mock("./editor/actions", () => ({
  loadTitlesAction: async () => [],
  loadSharedTitlesAction: shared.loadSharedTitlesAction,
  loadLinkPreviewsAction: async () => [],
}));
vi.mock("./editor/files/actions", () => ({
  loadFileStatesAction: async () => [],
  loadSharedFileStatesAction: shared.loadSharedFileStatesAction,
}));
vi.mock("./follow-changes", () => ({
  followChanges: () => ({ stop: () => {}, refreshed: () => {} }),
}));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(async () => ({
    data: { user: { id: "anna" } },
    error: null,
  })),
  signOut: vi.fn(async () => {}),
}));
vi.mock("@/lib/auth/client", () => ({ authClient: auth }));

vi.setConfig({ testTimeout: 30_000 });
const soon = (check: () => void) => waitFor(check, { timeout: 15_000 });

let service: TestService;
beforeEach(() => {
  service = new TestService();
  service.doc.getXmlFragment(FRAGMENT).insert(
    0,
    createTypes([
      {
        type: "heading",
        attrs: { id: "aaaaaaaaaaaa", level: 1 },
        content: [{ type: "text", text: "Teil eins" }],
      },
      {
        type: "heading",
        attrs: { id: "bbbbbbbbbbbb", level: 2 },
        content: [{ type: "text", text: "Teil zwei" }],
      },
      {
        type: "heading",
        attrs: { id: "cccccccccccc", level: 2 },
        content: [{ type: "text", text: "Teil drei" }],
      },
    ]),
  );
  vi.stubGlobal("WebSocket", service.WebSocket);
});
afterEach(() => {
  cleanup();
  dismissText();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const show = (pageId: string, canEdit = true, lock: Lock | null = null) => (
  <>
    <RescuedTextSheet />
    <EditablePage
      canEdit={canEdit}
      lock={lock}
      accountId="anna"
      workspaceId="w"
      place={{ kind: "project", id: "place", maxFileBytes: 10 }}
      pageId={pageId}
    >
      <p>HTML vom Server</p>
    </EditablePage>
  </>
);
const field = () => screen.getByRole("textbox", { name: "Inhalt der Seite" });
const write = (text: string) => {
  const { editor } = field() as HTMLElement & { editor: Editor };
  act(() => void editor.view.dispatch(editor.state.tr.insertText(text, 1)));
};

describe("EditablePage", () => {
  it("shows the HTML to a reader and asks the service for nothing", async () => {
    render(show("reader", false));
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(screen.getByText("HTML vom Server")).toBeTruthy();
    expect(service.received).toHaveLength(0);
  });

  it("shows the HTML until everything is there, then the editor", async () => {
    document.cookie = "qatlas-one-outline-pinned=1";
    render(
      <OutlineProvider headings={[]}>
        <div>
          {show("writer")}
          <OutlineMargin isPinned />
        </div>
      </OutlineProvider>,
    );
    expect(screen.getByText("HTML vom Server")).toBeTruthy();
    await soon(() => expect(field().textContent).toContain("Teil eins"));
    expect(screen.queryByText("HTML vom Server")).toBeNull();
    expect(saveMark("confirmed")).toBeTruthy();
    const outline = await screen.findByRole("navigation", {
      name: "Inhaltsverzeichnis",
    });
    expect(outline.querySelector("a")?.getAttribute("href")).toBe(
      "#block-aaaaaaaaaaaa",
    );
    expect(field().querySelector("#block-aaaaaaaaaaaa")).not.toBeNull();

    write("Mein ");
    await soon(() => expect(outline.textContent).toContain("Mein Teil eins"));
    // Of somebody else.
    const theirs = service.doc.getXmlFragment(FRAGMENT).get(1) as XmlElement;
    service.doc.once("update", (update: Uint8Array) => {
      for (const socket of service.sockets) {
        socket.answer((it) => it.createSyncMessage().writeUpdate(update));
      }
    });
    (theirs.get(0) as XmlText).insert(0, "Ihr ");
    await soon(() => expect(outline.textContent).toContain("Ihr Teil zwei"));
    fireEvent.click(screen.getByRole("link", { name: "Teil drei" }));
    expect(window.location.hash).toBe("#block-cccccccccccc");
    const { editor } = field() as HTMLElement & { editor: Editor };
    expect(editor.state.selection.$from.parent.textContent).toBe("Teil drei");
    expect(document.activeElement).toBe(field());
    await soon(() => {
      expect(service.doc.getXmlFragment(FRAGMENT).get(0).toString()).toContain(
        "Mein Teil eins",
      );
      expect(saveMark("confirmed")).toBeTruthy();
    });
  });

  it("has the bar for touch instead of the one beside the text where that is needed", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }));
    render(show("phone"));
    await soon(() => expect(field().textContent).toContain("Teil eins"));
    const { editor } = field() as HTMLElement & { editor: Editor };
    act(() => {
      editor.view.focus();
      editor.commands.setTextSelection({ from: 1, to: 5 });
    });
    const [bar, ...others] = await screen.findAllByRole("toolbar");
    expect(bar!.getAttribute("aria-label")).toBe("Seite bearbeiten");
    expect(others).toHaveLength(0);
  });

  it("stays readable when the service cannot be reached", async () => {
    service.isReachable = false;
    render(show("offline"));
    await soon(() =>
      expect(screen.getByText(/gerade nicht schreiben/)).toBeTruthy(),
    );
    expect(screen.getByText("HTML vom Server")).toBeTruthy();
  });

  it("keeps the text and takes no more of it when the page is full", async () => {
    render(show("full"));
    await soon(() => expect(field()).toBeTruthy());
    service.isStoring = false;
    write("Noch da ");
    act(() => service.close(COLLAB_CLOSE.full));
    await soon(() =>
      expect(screen.getByText(/zu viele Personen/)).toBeTruthy(),
    );
    expect(field().textContent).toContain("Noch da Teil eins");
    expect(field().getAttribute("contenteditable")).toBe("false");
    expect(saveMark("local")).toBeTruthy();

    service.isStoring = true;
    fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await soon(() => expect(saveMark("confirmed")).toBeTruthy());
    expect(field().getAttribute("contenteditable")).toBe("true");
  });

  it("goes back to the HTML without the right to edit and offers the text once", async () => {
    const { rerender } = render(show("lost"));
    await soon(() => expect(field()).toBeTruthy());
    service.isStoring = false;
    write("Verloren ");
    act(() => service.authorize("readonly"));
    await soon(() => expect(router.refresh).toHaveBeenCalled());
    expect(screen.getByText("HTML vom Server")).toBeTruthy();
    expect(
      screen.queryByRole("textbox", { name: "Inhalt der Seite" }),
    ).toBeNull();
    // The server answers that the account only reads.
    rerender(show("lost", false));
    expect(
      screen.getByText("Du darfst diese Seite nur noch lesen."),
    ).toBeTruthy();
    const text = screen.getByLabelText("Dein Text") as HTMLTextAreaElement;
    expect(text.value).toContain("Verloren");

    // Closed by accident it is not gone yet.
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    expect(screen.getByLabelText("Dein Text")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Text verwerfen" }));
    expect(screen.queryByLabelText("Dein Text")).toBeNull();
  });

  it("only reads while the page is locked, with the reason, and is written in again after that", async () => {
    const isWritable = () => field().getAttribute("contenteditable");
    const { rerender } = render(show("locked"));
    await soon(() => expect(isWritable()).toBe("true"));
    service.isStoring = false;
    write("Zu spät ");
    act(() => service.lock(true));
    await soon(() => expect(isWritable()).toBe("false"));
    await soon(() =>
      expect(
        screen.getByLabelText<HTMLTextAreaElement>("Dein Text").value,
      ).toBe("Zu spät "),
    );
    expect(screen.getByText(/Die Seite wurde gesperrt/)).toBeTruthy();
    expect(screen.queryByText(/nur noch lesen/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    fireEvent.click(screen.getByRole("button", { name: "Text verwerfen" }));
    await soon(() =>
      expect(field().textContent).toBe("Teil einsTeil zweiTeil drei"),
    );
    // What stands around the text is asked for, and gives the same answer.
    expect(router.refresh).toHaveBeenCalledOnce();
    rerender(show("locked", true, "locked"));
    expect(document.querySelector('[data-save="confirmed"]')).toBeNull();
    expect(router.refresh).toHaveBeenCalledOnce();

    service.isStoring = true;
    act(() => service.lock(false));
    await soon(() => expect(router.refresh).toHaveBeenCalledTimes(2));
    rerender(show("locked"));
    await soon(() => expect(isWritable()).toBe("true"));
    write("Neu ");
    await soon(() =>
      expect(service.doc.getXmlFragment(FRAGMENT).get(0).toString()).toContain(
        ">Neu Teil eins<",
      ),
    );
    expect(screen.queryByLabelText("Dein Text")).toBeNull();
  });

  it("opens a locked page only to read", async () => {
    service.scope = "readonly";
    service.protection = "locked";
    render(show("opened-locked", true, "locked"));
    await soon(() => expect(field().textContent).toContain("Teil eins"));
    expect(field().getAttribute("contenteditable")).toBe("false");
    expect(field().getAttribute("aria-readonly")).toBe("true");
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.queryByText(/nur noch lesen/)).toBeNull();
  });

  it("says that only others may write, not that a right is gone", async () => {
    const { rerender } = render(show("restricted"));
    await soon(() =>
      expect(field().getAttribute("contenteditable")).toBe("true"),
    );
    act(() => service.protect("restricted", false));
    await soon(() =>
      expect(field().getAttribute("contenteditable")).toBe("false"),
    );
    expect(router.refresh).toHaveBeenCalledOnce();
    rerender(show("restricted", true, "restricted"));
    screen.getByText(/dürfen nur bestimmte Personen bearbeiten/);
    expect(screen.queryByText(/nur noch lesen/)).toBeNull();
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("hides a page that can no longer be seen", async () => {
    render(show("gone"));
    await soon(() => expect(field()).toBeTruthy());
    act(() => service.close(COLLAB_CLOSE.notFound));
    await soon(() =>
      expect(screen.getByText(/gibt es nicht mehr/)).toBeTruthy(),
    );
    expect(screen.queryByText("HTML vom Server")).toBeNull();
    expect(document.body.textContent).not.toContain("Teil eins");
  });
});

describe("a page that is shared", () => {
  const PAGE = "00000000-0000-4000-8000-000000000002";
  const showShared = (canEdit = true) => (
    <EditablePage
      canEdit={canEdit}
      accountId="anna"
      workspaceId="w"
      place={null}
      pageId={PAGE}
    >
      <p>HTML vom Server</p>
    </EditablePage>
  );

  it("is written in without its place and shows its files from there", async () => {
    service.doc
      .getXmlFragment(FRAGMENT)
      .insert(0, [
        ...createTypes([
          { type: "image", attrs: { id: "cccccccccccc", file: FILE } },
        ]),
      ]);
    render(showShared());
    await soon(() => expect(field().querySelector("img")).not.toBeNull());
    expect(field().querySelector("img")!.getAttribute("src")).toBe(
      `/api/v1/shared-pages/${PAGE}/files/${FILE}/content`,
    );
    expect(shared.loadSharedFileStatesAction).toHaveBeenCalledWith(PAGE, [
      FILE,
    ]);
    write("Von außen ");
    await soon(() => expect(saveMark("confirmed")).toBeTruthy());
  });

  it("goes back to the HTML when the account may only read it from now on", async () => {
    const { rerender } = render(showShared());
    await soon(() => expect(field()).toBeTruthy());
    act(() => service.close(COLLAB_CLOSE.notFound));
    await soon(() => expect(router.refresh).toHaveBeenCalled());
    rerender(showShared(false));
    expect(screen.getByText("HTML vom Server")).toBeTruthy();
    expect(
      screen.getByText("Du darfst diese Seite nur noch lesen."),
    ).toBeTruthy();
  });
});

describe("SignOutButton", () => {
  it("asks before it deletes text that is not stored", async () => {
    const assign = vi.fn();
    vi.spyOn(window.location, "assign").mockImplementation(assign);
    render(show("sign-out"));
    await soon(() => expect(field()).toBeTruthy());
    service.isStoring = false;
    write("Privat ");
    render(<SignOutButton accountId="anna" />, { wrapper: WithFrameTexts });
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    fireEvent.click(screen.getByRole("button", { name: "Abmelden" }));
    // The text of the dialog is there before an effect opens it, and only then it has roles.
    const confirm = await screen.findByRole(
      "button",
      { name: "Abmelden und Text löschen" },
      { timeout: 15_000 },
    );
    expect(auth.signOut).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await soon(() => expect(assign).toHaveBeenCalled());
    expect(document.body.textContent).not.toContain("Privat");

    // Nothing is left to ask about.
    cleanup();
    render(<SignOutButton accountId="anna" />, { wrapper: WithFrameTexts });
    fireEvent.click(screen.getByRole("button", { name: "Abmelden" }));
    await soon(() => expect(assign).toHaveBeenCalledTimes(2));
  });
});
