// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deleteWorkspaceAction } from "./delete-actions";
import { DeleteWorkspaceSetting } from "./delete-workspace";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("./delete-actions", () => ({ deleteWorkspaceAction: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const click = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));
const input = (name: RegExp) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });
const type = (name: RegExp, value: string) =>
  fireEvent.change(input(name), { target: { value } });
const send = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Workspace löschen" });

async function ask() {
  render(<DeleteWorkspaceSetting id="w" name="Dach" />);
  await click("Löschen");
}

it("needs name and code and keeps the name after a refusal", async () => {
  vi.mocked(deleteWorkspaceAction).mockResolvedValue({
    status: "refused",
    field: "code",
    message: "Der Code stimmt nicht.",
  });
  await ask();
  expect(
    screen.getByRole("link", { name: "Zum Export" }).getAttribute("href"),
  ).toBe("/workspaces/w/einstellungen/export");
  expect(send().disabled).toBe(true);
  type(/zur Bestätigung/, "Dach");
  expect(send().disabled).toBe(true);
  type(/Authenticator/, "123456");
  expect(send().disabled).toBe(false);
  await click("Workspace löschen");
  expect(deleteWorkspaceAction).toHaveBeenCalledWith("w", {
    name: "Dach",
    code: "123456",
  });
  expect(screen.getByRole("alert").textContent).toBe("Der Code stimmt nicht.");
  expect(input(/Authenticator/).getAttribute("aria-invalid")).toBe("true");
  expect(input(/Authenticator/).value).toBe("");
  expect(input(/zur Bestätigung/).value).toBe("Dach");
  expect(document.activeElement).toBe(input(/Authenticator/));
});

it("offers the way to set up the second factor", async () => {
  vi.mocked(deleteWorkspaceAction).mockResolvedValue({
    status: "refused",
    field: null,
    message: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
    setup: true,
  });
  await ask();
  type(/zur Bestätigung/, "Dach");
  type(/Authenticator/, "123456");
  await click("Workspace löschen");
  expect(
    screen
      .getByRole("link", { name: "Zwei-Faktor-Anmeldung einrichten" })
      .getAttribute("href"),
  ).toBe("/konto/zwei-faktor");
});

it("leaves for the next workspace once it is deleted", async () => {
  vi.mocked(deleteWorkspaceAction).mockResolvedValue({ status: "deleted" });
  await ask();
  type(/zur Bestätigung/, "Dach");
  type(/Authenticator/, "123456");
  await click("Workspace löschen");
  expect(router.replace).toHaveBeenCalledWith("/");
  expect(router.refresh).toHaveBeenCalled();
});
