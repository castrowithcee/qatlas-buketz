// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FieldOptions, type FieldFormAction } from "./field-admin";

afterEach(cleanup);

const options = ["a", "b", "c"].map((id) => ({
  id,
  name: id,
  color: "gray" as const,
  active: true,
  version: 1,
}));

describe("FieldOptions", () => {
  it.each([
    [0, 2, "c"], // down: behind the target
    [2, 0, ""], // to the front
    [2, 1, "a"], // up: in front of the target
  ])("moves option %i onto %i behind %j", async (from, to, after) => {
    const change = vi.fn<FieldFormAction>().mockResolvedValue(null);
    const { container } = render(
      <FieldOptions
        fieldName="Feld"
        options={options}
        hidden={{ fieldId: "f" }}
        createAction={vi.fn<FieldFormAction>()}
        changeAction={change}
      />,
    );
    const rows = container.querySelectorAll("li");
    fireEvent.dragStart(rows[from]!.querySelector("[draggable]")!, {
      dataTransfer: { setData: vi.fn(), setDragImage: vi.fn() },
    });
    fireEvent.drop(rows[to]!);
    await waitFor(() => expect(change).toHaveBeenCalled());
    const form = change.mock.calls[0]![1];
    expect(Object.fromEntries(form)).toEqual({
      fieldId: "f",
      optionId: options[from]!.id,
      version: "1",
      intent: "move",
      after,
    });
  });
});
