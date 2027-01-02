// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offerUndo } from "@/app/_ui/undo";
import type { BaseEntry } from "@/lib/bases";
import { buttonRunAction, pressButtonAction } from "./button-actions";
import { ButtonCell } from "./button-cell";
import { SourceContext, type EntrySource } from "./source";
import type { EntryField } from "./types";

vi.mock("./button-actions", () => ({
  buttonRunAction: vi.fn(),
  pressButtonAction: vi.fn(),
}));
vi.mock("@/app/_ui/undo", () => ({ offerUndo: vi.fn() }));
vi.mock("./cell-editor", () => ({ cellId: () => "cell" }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

const field = {
  id: "f",
  name: "Knopf",
  type: "button",
  label: "Nachbestellen",
  usable: true,
} as EntryField;

function show(canEdit = true, usable = true) {
  const source = {
    place: { accountId: "a", workspaceId: "w", baseId: "b", tableId: "t" },
    canEdit,
  } as EntrySource;
  render(
    <SourceContext value={source}>
      <ButtonCell
        entry={{ id: "e" } as BaseEntry}
        field={{ ...field, usable }}
      />
    </SourceContext>,
  );
  return screen.getByRole("button", { name: "Nachbestellen" });
}
const said = () =>
  vi.mocked(offerUndo).mock.calls.map(([offer]) => offer!.text);

describe("ButtonCell", () => {
  it("presses once for a double click and says what became of it", async () => {
    vi.mocked(pressButtonAction).mockResolvedValue({
      status: "pressed",
      runId: "r",
    });
    vi.mocked(buttonRunAction)
      .mockResolvedValueOnce({ id: "r", status: "waiting", reason: null })
      .mockResolvedValue({ id: "r", status: "done", reason: null });
    const button = show();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(pressButtonAction).toHaveBeenCalledTimes(1);
    expect(said()).toEqual(["„Knopf“: Regel ausgeführt"]);
    expect(button.getAttribute("aria-busy")).toBe("false");
  });

  it.each([
    [
      { status: "done" as const, reason: "nothing_to_do" as const },
      "Nichts zu tun",
    ],
    [
      { status: "failed" as const, reason: "not_possible" as const },
      "Die Regel konnte nicht ausgeführt werden.",
    ],
  ])("says %o in words", async (run, text) => {
    vi.mocked(pressButtonAction).mockResolvedValue({
      status: "pressed",
      runId: "r",
    });
    vi.mocked(buttonRunAction).mockResolvedValue({ id: "r", ...run });
    fireEvent.click(show());
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(said()).toEqual([`„Knopf“: ${text}`]);
  });

  it.each([
    [false, true, "bearbeiten dürfen"],
    [true, false, "keine Regel aktiv"],
  ])("tells why it does nothing", (canEdit, usable, reason) => {
    const button = show(canEdit, usable);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(pressButtonAction).not.toHaveBeenCalled();
    expect(said()[0]).toContain(reason);
  });
});
