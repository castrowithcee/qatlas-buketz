// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { changeLinkPreviewsAction } from "./actions";
import { LinkPreviewsForm } from "./link-previews-form";

vi.mock("./actions", () => ({ changeLinkPreviewsAction: vi.fn() }));

afterEach(cleanup);

it("keeps the choice after a conflict and saves with the named version", async () => {
  vi.mocked(changeLinkPreviewsAction).mockResolvedValue({
    tone: "error",
    message: "Die Einstellung wurde inzwischen geändert.",
    entered: { enabled: false, version: "2" },
  });
  const { container } = render(<LinkPreviewsForm enabled version="1" />);
  const box = () =>
    screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Vorschauen externer Links abrufen",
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
