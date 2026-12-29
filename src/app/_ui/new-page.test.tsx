// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claimNewPage, NewPageButton } from "./new-page";
import { createPageAction, type NewPageAnswer } from "./page-actions";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("./page-actions", () => ({ createPageAction: vi.fn() }));
vi.mock("./page-tree-store", () => ({ reloadPlace: vi.fn() }));

const place = { kind: "project" as const, id: "r" };
const refused = vi.fn();
const show = () =>
  render(
    <>
      <NewPageButton workspaceId="w" place={place} onRefused={refused}>
        Seite
      </NewPageButton>
      <NewPageButton
        workspaceId="w"
        place={place}
        parentId="above"
        onRefused={refused}
      >
        Unterseite
      </NewPageButton>
    </>,
  );
const press = (name: string, detail = 1) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }), { detail });
  });
const standIn = () => screen.queryByLabelText("Neue Seite wird angelegt");

let answer: (value: NewPageAnswer) => void;
const created = (pageId: string) =>
  act(async () =>
    answer({ status: "created", pageId, href: `/pages/${pageId}` }),
  );

beforeEach(() => {
  vi.mocked(createPageAction).mockReset();
  vi.mocked(createPageAction).mockImplementation(
    () => new Promise((resolve) => (answer = resolve)),
  );
  push.mockReset();
  refused.mockReset();
});
afterEach(cleanup);

it("creates one page however often it is asked, until that one is there", async () => {
  show();
  await press("Seite");
  await press("Seite");
  await press("Unterseite");
  // The keyboard of a phone opens for it during the tap.
  expect(document.activeElement).toBe(standIn());
  await created("p");
  expect(push).toHaveBeenCalledExactlyOnceWith("/pages/p");
  // The answer is in, the new page is not shown yet.
  await press("Seite");
  expect(createPageAction).toHaveBeenCalledExactlyOnceWith({
    workspaceId: "w",
    place,
    parentId: null,
  });

  fireEvent.change(standIn()!, { target: { value: "Ab" } });
  expect(claimNewPage("another")).toBeNull();
  expect(claimNewPage("p")).toBe("Ab");
  expect(claimNewPage("p")).toBeNull();
  await act(() => new Promise((resolve) => setTimeout(resolve)));
  expect(standIn()).toBeNull();
});

it("ignores the second click of a double click", async () => {
  show();
  await press("Seite", 2);
  expect(createPageAction).not.toHaveBeenCalled();
});

it("says why no page came and can be asked again", async () => {
  show();
  await press("Unterseite");
  await act(async () =>
    answer({ status: "refused", message: "Dafür fehlt dir die Berechtigung." }),
  );
  expect(refused).toHaveBeenCalledExactlyOnceWith(
    "Dafür fehlt dir die Berechtigung.",
  );
  expect(standIn()).toBeNull();
  vi.mocked(createPageAction).mockRejectedValue(new Error("offline"));
  await press("Unterseite");
  expect(refused).toHaveBeenLastCalledWith(
    "Das hat nicht geklappt. Prüfe die Verbindung.",
  );
  expect(push).not.toHaveBeenCalled();
});
