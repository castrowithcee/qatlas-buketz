// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { renameSharedPageAction } from "./actions";
import { SharedPageHead } from "./shared-page-head";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./actions", () => ({ renameSharedPageAction: vi.fn() }));

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(cleanup);

const page = {
  id: "s",
  title: "Preise",
  version: 7,
  canEdit: true,
  protection: "none" as const,
  path: [{ id: "o", title: "Angebot" }],
};
const items = () => {
  const name = "Aktionen für Preise";
  fireEvent.click(screen.getByRole("button", { name }));
  return within(screen.getByRole("menu", { name })).getAllByRole("menuitem");
};

it("leads up only through what is shared, and offers a reader the address alone", () => {
  render(<SharedPageHead workspaceId="w" page={{ ...page, canEdit: false }} />);
  const way = within(screen.getByRole("navigation", { name: "Pfad" }))
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
  expect(way).toEqual([
    ["Mit mir geteilt", "/workspaces/w/geteilt"],
    ["Angebot", "/workspaces/w/geteilt/o"],
  ]);
  expect(items().map(({ textContent }) => textContent)).toEqual([
    "Link kopieren",
  ]);
});

it("says that the page is locked, and offers neither to change nor to unlock it", () => {
  render(
    <SharedPageHead workspaceId="w" page={{ ...page, protection: "locked" }} />,
  );
  screen.getByText("Gesperrt");
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(items().map(({ textContent }) => textContent)).toEqual([
    "Link kopieren",
  ]);
});

it("says that only certain people change the page, and lets those among them rename it", () => {
  const show = (canEdit: boolean) =>
    render(
      <SharedPageHead
        workspaceId="w"
        page={{ ...page, protection: "restricted", canEdit }}
      />,
    );
  const { unmount } = show(false);
  screen.getByText("Eingeschränkt");
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(items()).toHaveLength(1);
  unmount();
  show(true);
  screen.getByText("Eingeschränkt");
  expect(items()[0]!.textContent).toBe("Umbenennen");
});

it("renames on the title that was seen, and goes on after a conflict", async () => {
  render(<SharedPageHead workspaceId="w" page={page} />);
  fireEvent.click(items()[0]!);
  const field = screen.getByRole("textbox", { name: "Titel" });
  fireEvent.change(field, { target: { value: "Preisliste" } });
  const submit = () =>
    act(async () => void fireEvent.submit(field.closest("form")!));
  vi.mocked(renameSharedPageAction).mockResolvedValueOnce({
    status: "refused",
    message: "Heißt anders.",
    now: { version: 9 },
  });
  await submit();
  expect(screen.getByRole("alert").textContent).toBe("Heißt anders.");
  vi.mocked(renameSharedPageAction).mockResolvedValueOnce({
    status: "done",
    message: "Umbenannt.",
  });
  await submit();
  expect(vi.mocked(renameSharedPageAction).mock.calls).toEqual([
    [{ pageId: "s", version: 7, title: "Preisliste" }],
    [{ pageId: "s", version: 9, title: "Preisliste" }],
  ]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Umbenannt.");
});
