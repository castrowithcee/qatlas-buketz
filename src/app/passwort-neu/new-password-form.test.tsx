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
import { NewPasswordForm } from "./new-password-form";

vi.mock("@/lib/auth/client", () => ({
  authClient: { resetPassword: vi.fn() },
}));
afterEach(cleanup);

it.each([
  [false, "Dein neues Passwort ist gespeichert."],
  [true, "Dein neues Passwort ist gespeichert. Alle Tokens sind widerrufen."],
])("sends whether to revoke the tokens: %s", async (isChosen, told) => {
  vi.mocked(authClient.resetPassword).mockResolvedValue({ error: null });
  render(<NewPasswordForm token="link" app={null} />);
  const choice = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Auch alle Tokens widerrufen",
  });
  expect(choice.checked).toBe(false);
  if (isChosen) fireEvent.click(choice);
  await act(async () => void fireEvent.submit(choice.form!));
  expect(authClient.resetPassword).toHaveBeenLastCalledWith(
    expect.objectContaining({ token: "link", revokeTokens: isChosen }),
  );
  expect(screen.getByRole("status").textContent).toBe(told);
});
