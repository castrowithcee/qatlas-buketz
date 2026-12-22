// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConvertFieldForm,
  type ConversionAction,
  type ConversionState,
  type ShownPreview,
} from "./field-conversion";

afterEach(cleanup);

const none = { total: 0, unnamed: 0, names: [] };
const shown: ShownPreview = {
  preview: {
    type: "number",
    state: "s1",
    values: {
      total: 3,
      converted: 1,
      notConvertible: 2,
      hidden: 1,
      hiddenNotConvertible: 1,
    },
    newOptions: { total: 2, unnamed: 1, names: ["Rot"] },
    reactivatedOptions: none,
    deactivatedOptions: 0,
    defaults: {
      total: 1,
      notConvertible: 1,
      hidden: 0,
      hiddenNotConvertible: 0,
      items: [
        {
          projectFieldId: "b",
          projectId: "p",
          projectName: "Projekt A",
          target: "task",
          text: "bald",
          newText: null,
        },
      ],
    },
    withoutHistory: true,
  },
  items: [{ target: "task", id: "t", name: "<b>Titel</b>", text: "bald" }],
  next: { name: "titel", id: "t" },
  later: false,
};

async function open(answer: ConversionState) {
  const action = vi.fn<ConversionAction>().mockResolvedValue(answer);
  const view = render(
    <ConvertFieldForm
      action={action}
      workspaceId="w"
      field={{ id: "f", name: "Feld", type: "text" }}
    />,
  );
  await act(async () =>
    fireEvent.click(view.getByRole("button", { name: /Vorschau/ })),
  );
  return { view, action };
}
const sent = (action: ReturnType<typeof vi.fn>, call: number) =>
  Object.fromEntries(action.mock.calls[call]![1] as FormData);

describe("ConvertFieldForm", () => {
  it("offers only the allowed targets", () => {
    const { container } = render(
      <ConvertFieldForm
        action={vi.fn<ConversionAction>()}
        workspaceId="w"
        field={{ id: "f", name: "Feld", type: "number" }}
      />,
    );
    expect(
      [...container.querySelectorAll("option")].map((o) => o.value),
    ).toEqual(["text", "single_select", "multi_select"]);
  });

  it("says what to do instead for a person field", () => {
    const { container } = render(
      <ConvertFieldForm
        action={vi.fn<ConversionAction>()}
        workspaceId="w"
        field={{ id: "f", name: "Feld", type: "person" }}
      />,
    );
    expect(container.querySelector("form")).toBeNull();
    expect(container.textContent).toContain("lege ein neues Feld an");
  });

  it("shows the preview and confirms the number that it shows", async () => {
    const { view, action } = await open({
      attempt: 1,
      tone: "info",
      message: "Noch ist nichts geändert.",
      target: "number",
      shown,
    });
    const text = view.container.textContent;
    for (const part of [
      "Werte: 3",
      "Übernommen: 1",
      "Nicht umwandelbar: 2",
      "Von allen für dich verborgen oder im Papierkorb: 1",
      "Aufgabe: <b>Titel</b>",
      "Alter Wert: bald",
      "wird entfernt",
      "keinen Verlauf",
      "nach Werten aus dem Papierkorb benannt",
    ]) {
      expect(text).toContain(part);
    }
    const box = view.getByRole("checkbox", {
      name: "Ja, 2 Werte leeren, die sich nicht umwandeln lassen",
    }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await act(async () =>
      fireEvent.click(view.getByRole("button", { name: /Umwandeln:/ })),
    );
    expect(sent(action, 1)).toEqual({
      workspaceId: "w",
      fieldId: "f",
      to: "number",
      state: "s1",
      afterName: "titel",
      afterId: "t",
      emptied: "2",
      intent: "convert",
    });
  });
});
