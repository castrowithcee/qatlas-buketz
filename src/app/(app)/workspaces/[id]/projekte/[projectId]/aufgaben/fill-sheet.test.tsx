// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Fill } from "./actions";
import { useFillSheet } from "./fill-sheet";

const server = vi.hoisted(() => ({ complete: vi.fn() }));
vi.mock("./actions", () => ({ completeAction: server.complete }));

afterEach(cleanup);

const fill: Fill = {
  projectId: "p",
  taskId: "t",
  title: "Bad",
  version: 3,
  status: "done",
  controls: [
    {
      name: "field.1",
      label: "Freigabe",
      duty: "Pflicht in einem weiteren Projekt",
      kind: "text",
      field: { id: "1", type: "text" },
    },
  ],
};

function Opener() {
  const sheet = useFillSheet();
  return (
    <>
      <button type="button" onClick={() => sheet.open(fill)}>
        Erledigen
      </button>
      {sheet.sheet}
    </>
  );
}

const open = () => {
  render(<Opener />);
  const button = screen.getByRole("button", { name: "Erledigen" });
  button.focus();
  fireEvent.click(button);
  return button;
};
const input = () =>
  screen.getByLabelText<HTMLTextAreaElement>(
    "Freigabe (Pflicht in einem weiteren Projekt)",
  );
const send = () =>
  act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Speichern und erledigen" }),
    );
  });

describe("FillSheet", () => {
  it("names the fields, takes the focus and gives it back on cancel", () => {
    const button = open();
    expect(document.activeElement).toBe(input());
    fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(server.complete).not.toHaveBeenCalled();
  });

  it("keeps the input when refused or unanswered, and closes once saved", async () => {
    server.complete
      .mockResolvedValueOnce({ status: "refused", message: "Abgelehnt." })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ status: "saved" });
    open();
    fireEvent.change(input(), { target: { value: "ja" } });
    await send();
    expect(screen.getByRole("alert").textContent).toContain("Abgelehnt.");
    expect(input().value).toBe("ja");
    await send();
    expect(screen.getByRole("alert").textContent).toContain("Keine Antwort");
    expect(input().value).toBe("ja");
    await send();
    expect(screen.queryByRole("dialog")).toBeNull();
    const sent = server.complete.mock.calls[2]![1] as FormData;
    expect(Object.fromEntries(sent)).toMatchObject({
      version: "3",
      status: "done",
      fill: "field.1",
      "field.1": "ja",
    });
  });
});
