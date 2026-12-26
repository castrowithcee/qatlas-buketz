// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { authClient } from "@/lib/auth/client";
import { PasswordButton } from "./password-button";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/lib/auth/client", () => ({
  authClient: { changePassword: vi.fn() },
}));
afterEach(cleanup);

const changePassword = vi.mocked(authClient.changePassword);
const choice = () =>
  screen.getByRole<HTMLInputElement>("checkbox", { hidden: true });
const open = () =>
  fireEvent.click(screen.getByRole("button", { name: "Passwort ändern" }));
const send = () => act(async () => void fireEvent.submit(choice().form!));

it("revokes the tokens only if that is chosen, and tells what became of them", async () => {
  render(<PasswordButton />);
  open();
  expect(choice().closest("label")!.textContent).toBe(
    "Auch alle Tokens widerrufen",
  );
  expect(choice().checked).toBe(false);
  changePassword.mockResolvedValue({ error: null });
  await send();
  expect(changePassword).toHaveBeenLastCalledWith(
    expect.objectContaining({ revokeTokens: false }),
  );
  expect(screen.getByRole("status").textContent).toContain(
    "Deine Tokens gelten weiter.",
  );

  open();
  expect(choice().checked).toBe(false);
  fireEvent.click(choice());
  changePassword.mockResolvedValue({ error: { status: 500 } });
  await send();
  expect(screen.queryByRole("status")).toBeNull();
  expect(choice().checked).toBe(true);

  changePassword.mockResolvedValue({ error: null });
  await send();
  expect(changePassword).toHaveBeenLastCalledWith(
    expect.objectContaining({ revokeTokens: true }),
  );
  expect(screen.getByRole("status").textContent).toContain(
    "Alle Tokens sind widerrufen.",
  );
});
