// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claimNewPage } from "./new-page";
import { LivePageTitle, PageTitle } from "./page-title";
import { renamePageTitleAction } from "./page-title-actions";
import { TitleHeading } from "./title-heading";
import { dropUnsent } from "./use-save";

vi.mock("./page-title-actions", () => ({ renamePageTitleAction: vi.fn() }));
vi.mock("./new-page", () => ({ claimNewPage: vi.fn(() => null) }));
vi.mock("./page-tree-store", () => ({
  previewTitle: vi.fn(),
  reloadPlace: vi.fn(),
}));

const shown = { accountId: "a", pageId: "p", title: "Preise", version: 3 };
const place = { kind: "project" as const, id: "r" };
const show = () =>
  render(
    <article>
      <p data-testid="path">
        <LivePageTitle {...shown} />
      </p>
      <PageTitle place={place} {...shown} />
    </article>,
  );
const title = () => screen.getByRole("heading", { level: 1 });
const write = (text: string) => {
  act(() => title().focus());
  title().textContent = text;
  fireEvent.input(title());
};
const leave = () => act(async () => void fireEvent.blur(title()));

beforeEach(() => {
  vi.mocked(renamePageTitleAction).mockReset();
  vi.mocked(renamePageTitleAction).mockResolvedValue({
    status: "saved",
    value: "Preisliste",
    version: 4,
  });
});
afterEach(() => {
  cleanup();
  dropUnsent();
});

it("shows what is typed in the path at once and saves it when left", async () => {
  show();
  write("Preisliste");
  expect(screen.getByTestId("path").textContent).toBe("Preisliste");
  expect(renamePageTitleAction).not.toHaveBeenCalled();
  await leave();
  expect(renamePageTitleAction).toHaveBeenCalledExactlyOnceWith({
    place,
    pageId: "p",
    title: "Preisliste",
    base: "Preise",
  });
});

it("stores a title that was emptied as the one of a page without", async () => {
  vi.mocked(renamePageTitleAction).mockResolvedValue({
    status: "saved",
    value: "Ohne Titel",
    version: 4,
  });
  show();
  write("  ");
  expect(screen.getByTestId("path").textContent).toBe("Ohne Titel");
  await leave();
  expect(renamePageTitleAction).toHaveBeenCalledExactlyOnceWith({
    place,
    pageId: "p",
    title: "Ohne Titel",
    base: "Preise",
  });
  expect(title().textContent).toBe("");
});

it("shows the title of a page without one as a placeholder", () => {
  render(<PageTitle place={place} {...shown} title="Ohne Titel" />);
  expect(title().textContent).toBe("");
  expect(title().dataset.ph).toBe("Ohne Titel");
  expect(title().getAttribute("aria-label")).toBe("Ohne Titel");
  // The words themselves can be typed.
  write("Ohne Titel");
  expect(title().textContent).toBe("Ohne Titel");
});

it("has the cursor in the title of a page that was just asked for, once", () => {
  vi.mocked(claimNewPage).mockReturnValueOnce("").mockReturnValue(null);
  show();
  expect(document.activeElement).toBe(title());
  cleanup();
  show();
  expect(document.activeElement).not.toBe(title());
});

it("leaves Enter and arrow down to the text", () => {
  show();
  for (const key of ["Enter", "ArrowDown"]) {
    act(() => title().focus());
    expect(fireEvent.keyDown(title(), { key })).toBe(false);
  }
});

it("keeps the focus until the text can be written in, and takes what was typed there", async () => {
  show();
  act(() => title().focus());
  fireEvent.keyDown(title(), { key: "Enter" });
  expect(document.activeElement).toBe(title());
  const input = new InputEvent("beforeinput", {
    data: "Hallo",
    cancelable: true,
  });
  title().dispatchEvent(input);
  expect(input.defaultPrevented).toBe(true);
  const text = document.createElement("div");
  text.className = "ProseMirror";
  text.contentEditable = "true";
  const insertText = vi.fn();
  const focus = vi.fn();
  Object.assign(text, {
    editor: {
      commands: { focus },
      state: { tr: { insertText } },
      view: { dispatch: vi.fn() },
    },
  });
  title().closest("article")!.append(text);
  await vi.waitFor(() =>
    expect(focus).toHaveBeenCalledExactlyOnceWith("start"),
  );
  expect(insertText).toHaveBeenCalledExactlyOnceWith("Hallo", 1);
});

it("sets the title of somebody else against the entered one", async () => {
  vi.mocked(renamePageTitleAction).mockResolvedValueOnce({
    status: "refused",
    message: "Die Seite heißt inzwischen „Tarife“.",
    current: "Tarife",
  });
  show();
  write("Preisliste");
  await leave();
  screen.getByText("Die Seite heißt inzwischen „Tarife“.");
  await act(
    async () =>
      void fireEvent.click(
        screen.getByRole("button", { name: "Deine Eingabe übernehmen" }),
      ),
  );
  expect(renamePageTitleAction).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Preisliste", base: "Tarife" }),
  );
});

it("is text without the right to edit, also when very long", () => {
  const long = "Wort ".repeat(60).trim();
  render(<TitleHeading value={long} />);
  expect(title().textContent).toBe(long);
  expect(title().getAttribute("contenteditable")).toBeNull();
});
