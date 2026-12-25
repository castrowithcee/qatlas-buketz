// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { changeExternalBackupAction } from "./actions";
import { ExternalBackupForm } from "./external-backup-form";

vi.mock("./actions", () => ({ changeExternalBackupAction: vi.fn() }));

afterEach(cleanup);

it("keeps the choice after a conflict and saves with the named version", async () => {
  vi.mocked(changeExternalBackupAction).mockResolvedValue({
    tone: "error",
    message: "Die Einstellung wurde inzwischen geändert.",
    entered: { external: false, version: "2" },
  });
  const { container } = render(<ExternalBackupForm external version="1" />);
  const box = () =>
    screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Diese Instanz wird außerhalb von Buketz gesichert",
    });
  expect(box().checked).toBe(true);
  fireEvent.click(box());
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Speichern" })),
  );

  expect(box().checked).toBe(false);
  expect(screen.getByRole("alert").textContent).toContain("geändert");
  expect(
    container.querySelector<HTMLInputElement>('input[name="version"]')!.value,
  ).toBe("2");
});
