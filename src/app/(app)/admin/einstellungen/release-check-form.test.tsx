// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { changeReleaseCheckAction } from "./actions";
import { ReleaseCheckForm } from "./release-check-form";

vi.mock("./actions", () => ({ changeReleaseCheckAction: vi.fn() }));

afterEach(cleanup);

it("says what is sent and sends the switched off choice", async () => {
  vi.mocked(changeReleaseCheckAction).mockResolvedValue({
    tone: "info",
    message: "Gespeichert.",
  });
  render(<ReleaseCheckForm enabled version="1" />);
  const box = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Nach neuen Versionen suchen",
  });
  expect(box.checked).toBe(true);
  expect(
    document.getElementById(box.getAttribute("aria-describedby")!)!.textContent,
  ).toContain("Internetadresse des Servers");
  fireEvent.click(box);
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Speichern" })),
  );

  const [, form] = vi.mocked(changeReleaseCheckAction).mock.calls[0]!;
  expect(form.get("enabled")).toBeNull();
  expect(form.get("version")).toBe("1");
});
