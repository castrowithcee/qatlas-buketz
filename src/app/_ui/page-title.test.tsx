// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LivePageTitle, PageTitle } from "./page-title";
import { renamePageTitleAction } from "./page-title-actions";
import { TitleHeading } from "./title-heading";
import { dropUnsent } from "./use-save";

vi.mock("./page-title-actions", () => ({ renamePageTitleAction: vi.fn() }));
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

it("keeps the old title when the new one is empty", async () => {
  show();
  write("  ");
  await leave();
  expect(renamePageTitleAction).not.toHaveBeenCalled();
  expect(title().textContent).toBe("Preise");
});

it("leaves Enter and arrow down to the text", () => {
  show();
  for (const key of ["Enter", "ArrowDown"]) {
    act(() => title().focus());
    expect(fireEvent.keyDown(title(), { key })).toBe(false);
  }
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
