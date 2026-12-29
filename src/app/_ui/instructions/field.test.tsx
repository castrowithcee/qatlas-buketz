// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropUnsent } from "../use-save";
import {
  compareVersionsAction,
  restoreVersionAction,
  saveInstructionsAction,
} from "./actions";
import { InstructionsField } from "./field";
import type { InstructionsView } from "./view";

vi.mock("./actions", () => ({
  saveInstructionsAction: vi.fn(),
  compareVersionsAction: vi.fn(),
  restoreVersionAction: vi.fn(),
  loadVersionsAction: vi.fn(),
}));

const view: InstructionsView = {
  accountId: "a",
  target: { kind: "project", id: "p" },
  text: "Alt",
  version: 2,
  changeDenied: null,
  versions: {
    items: [2, 1].map((number) => ({
      id: String(number),
      number,
      author: "Anna",
      createdAt: "1.1.2026, 10:00",
    })),
    next: null,
  },
};
const show = (change: Partial<InstructionsView> = {}) =>
  render(
    <InstructionsField view={{ ...view, ...change }} placeholder="Beispiel" />,
  );
const field = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Anweisungen" });
const type = (value: string) =>
  fireEvent.change(field(), { target: { value } });
const press = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

beforeEach(() => vi.mocked(saveInstructionsAction).mockReset());
afterEach(() => {
  cleanup();
  dropUnsent();
});

describe("the instructions", () => {
  it("are plain text for who may not change them", () => {
    show({ text: "<b>fett</b>", changeDenied: "forbidden", versions: null });

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("<b>fett</b>")).toBeTruthy();
    expect(screen.getByText(/erzwingt ihn aber nicht/)).toBeTruthy();
  });

  it("lead to the second factor where only that is missing", () => {
    show({ changeDenied: "totp_required", versions: null });

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Zwei-Faktor-Anmeldung" }),
    ).toBeTruthy();
  });

  it("are saved with the text they are based on", async () => {
    vi.mocked(saveInstructionsAction).mockResolvedValue({
      status: "saved",
      value: "Neu",
      version: 3,
    });
    show();
    type("Neu");
    await press("Speichern");

    expect(saveInstructionsAction).toHaveBeenCalledWith(
      view.target,
      "Neu",
      "Alt",
    );
  });

  it("say what is wrong with a text and keep it", () => {
    show();
    type("x".repeat(8001));
    expect(screen.getByRole("alert").textContent).toContain("länger als 8000");
    type("a\u0007");
    expect(screen.getByRole("alert").textContent).toContain("Steuerzeichen");
    expect(field().value).toBe("a\u0007");
  });

  it("keep the input after a refusal and offer the choice after a conflict", async () => {
    vi.mocked(saveInstructionsAction).mockResolvedValue({
      status: "refused",
      message: "Jemand war schneller.",
      current: "Fremd",
    });
    show();
    type("Meins");
    await press("Speichern");

    expect(field().value).toBe("Meins");
    expect(screen.getByRole("alert").textContent).toContain("schneller");
    expect(
      screen.getByRole("region", { name: "Aktueller Stand" }).textContent,
    ).toContain("Fremd");
  });

  it("compare an earlier version with the current one and restore it", async () => {
    vi.mocked(compareVersionsAction).mockResolvedValue([
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: [
          { type: "removed", text: "Erst" },
          { type: "added", text: "Alt" },
        ],
      },
    ]);
    vi.mocked(restoreVersionAction).mockResolvedValue(null);
    show();

    await press("Fassung 1 vergleichen");
    expect(compareVersionsAction).toHaveBeenCalledWith(view.target, 1, 2);
    expect(
      screen.getByRole("region", { name: "Vorher" }).textContent,
    ).toContain("Erst");
    await press("Fassung wiederherstellen");
    expect(restoreVersionAction).toHaveBeenCalledWith(view.target, 1, 2);
  });
});
