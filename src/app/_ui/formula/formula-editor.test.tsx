// @vitest-environment happy-dom
import type { Editor } from "@tiptap/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormulaContext } from "@/lib/formulas";
import {
  EXAMPLE_CONTEXT,
  EXAMPLE_FIELDS,
  EXAMPLE_TABLE,
} from "@/lib/formulas/example";
import { FormulaEditor } from "./formula-editor";
import { selectOf } from "@/app/_ui/select-test";

const id = (name: string) =>
  `{#${EXAMPLE_FIELDS.find((field) => field.name === name)!.id}}`;
const ENTRIES = [
  { id: "article", name: "Schraube M8" },
  { id: "other", name: "Mutter M8" },
];

afterEach(cleanup);

type Props = Parameters<typeof FormulaEditor>[0];

async function show(stored: string | null, props: Partial<Props> = {}) {
  const onApply = vi.fn<Props["onApply"]>(async () => {});
  const onUnsavedChange = vi.fn();
  const element = (more: Partial<Props> = {}) => (
    <FormulaEditor
      stored={stored}
      place={EXAMPLE_TABLE}
      fieldId={null}
      format={null}
      entries={ENTRIES}
      read={async (entryId) => ({ ...EXAMPLE_CONTEXT, entryId })}
      onApply={onApply}
      onCancel={() => {}}
      onUnsavedChange={onUnsavedChange}
      {...props}
      {...more}
    />
  );
  const { rerender } = render(element());
  await act(async () => {});
  const field = screen.getByRole("textbox", { name: "Formel" });
  const { editor } = field as unknown as { editor: Editor };
  return {
    editor,
    onApply,
    onUnsavedChange,
    field,
    type: (text: string) =>
      act(async () => {
        editor.view.dispatch(editor.state.tr.insertText(text));
      }),
    update: (more: Partial<Props>) => act(async () => rerender(element(more))),
    text: () => field.textContent,
  };
}
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) =>
  act(async () => void fireEvent.click(button(name)));
const result = () => document.querySelector("output")?.textContent;
const EURO = "\u00a0€";

describe("FormulaEditor", () => {
  it("gives back the stored formula and the format, and tells what is not saved", async () => {
    const { onApply, onUnsavedChange, type } = await show(
      `${id("Preis")} * ${id("Bestand")}`,
    );
    expect(result()).toBe(`100,00${EURO}`);
    expect(onUnsavedChange).toHaveBeenLastCalledWith(false);
    await type(" * 2");
    expect(result()).toBe(`200,00${EURO}`);
    expect(onUnsavedChange).toHaveBeenLastCalledWith(true);
    const amount = screen.getByRole<HTMLInputElement>("radio", {
      name: "Betrag",
    });
    expect(amount.checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Zahl" }));
    expect(result()).toBe("200");
    await press("Übernehmen");
    expect(onApply).toHaveBeenLastCalledWith({
      stored: `${id("Preis")} * ${id("Bestand")} * 2`,
      format: { kind: "plain" },
    });
    // As calculated again.
    fireEvent.click(amount);
    await press("Übernehmen");
    expect(onApply.mock.lastCall![0].format).toBeNull();
  });

  it("says why it cannot be applied and keeps the focus", async () => {
    const { onApply, type } = await show(null);
    button("Übernehmen").focus();
    await press("Übernehmen");
    screen.getByText("Schreib zuerst eine Formel.");
    await type("1 +");
    expect(screen.queryByText("Schreib zuerst eine Formel.")).toBeNull();
    await press("Übernehmen");
    screen.getByText("Behebe zuerst den Fehler in der Formel.");
    expect(button("Übernehmen").getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button("Übernehmen"));
    expect(onApply).not.toHaveBeenCalled();
    await type(" 1");
    expect(button("Übernehmen").getAttribute("aria-disabled")).toBe("false");
  });

  it("waits for the answer and keeps everything when it is a refusal", async () => {
    const { onApply, onUnsavedChange, type, field, text } = await show(null);
    let answer: (refusal: Awaited<ReturnType<Props["onApply"]>>) => void;
    onApply.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    await type("{Preis} * 2");
    await press("Übernehmen");
    expect(button("Wird gesendet…").getAttribute("aria-busy")).toBe("true");
    expect(field.closest("[inert]")).not.toBeNull();
    await press("Wird gesendet…");
    expect(onApply).toHaveBeenCalledOnce();

    const { stored } = onApply.mock.lastCall![0];
    await act(async () =>
      answer({
        code: "invalid_value",
        message: "Das ergibt einen Kreis",
        start: 0,
        end: stored.indexOf(" *"),
      }),
    );
    screen.getByText("Die Formel wurde nicht übernommen.");
    screen.getByText("Das ergibt einen Kreis");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(
      field.querySelector<HTMLElement>(".formula-chip")!.dataset.state,
    ).toBe("wrong");
    expect(text()).toContain("* 2");
    expect(onUnsavedChange).toHaveBeenLastCalledWith(true);

    await press("Übernehmen");
    await act(async () => answer({ message: "Das Feld gibt es nicht mehr." }));
    screen.getByText("Das Feld gibt es nicht mehr.");
    expect(field.getAttribute("aria-invalid")).toBe("false");

    onApply.mockRejectedValue(new Error());
    await press("Übernehmen");
    screen.getByText("Das hat nicht geklappt. Versuch es erneut.");
    await type(" + 1");
    expect(screen.queryByText(/nicht geklappt/)).toBeNull();
  });

  it("shows errors of the caller until the formula changes, and those of an entry", async () => {
    const errors = [
      {
        code: "invalid_value",
        message: "Das Feld verwendet sich selbst",
        start: 0,
        end: id("Preis").length,
      } as const,
    ];
    const { type } = await show(id("Preis"), { errors });
    screen.getByText("Das Feld verwendet sich selbst");
    await type(" / 0");
    expect(screen.queryByText("Das Feld verwendet sich selbst")).toBeNull();
    screen.getByText("Durch 0 lässt sich nicht teilen");
    screen.getByText("Kein Ergebnis für diesen Eintrag");
    // Another entry may do.
    expect(button("Übernehmen").getAttribute("aria-disabled")).toBe("false");
  });

  it("puts in what mends an error", async () => {
    const { text } = await show("“Wein” & „rot“");
    await press("Nimm gerade Anführungszeichen");
    expect(text()).toBe('"Wein" & „rot“');
    await press("Nimm gerade Anführungszeichen");
    expect(result()).toBe("Weinrot");
  });

  it("only shows the values of the entry that is chosen now", async () => {
    const answers: Record<string, (context: FormulaContext) => void> = {};
    const read = vi.fn(
      (entryId: string) =>
        new Promise<FormulaContext>((resolve) => (answers[entryId] = resolve)),
    );
    const { update } = await show(id("Bestand"), { read });
    screen.getByText("Werte werden geladen …");
    const choose = (value: string) =>
      act(async () => {
        const select = selectOf(
          screen.getByRole("combobox", { name: "Ergebnis für" }),
        );
        fireEvent.change(select, { target: { value } });
      });
    await choose("other");
    const answer = (entryId: string, value: number) =>
      act(async () =>
        answers[entryId]!({ ...EXAMPLE_CONTEXT, entryId, read: () => value }),
      );
    await answer("article", 1);
    screen.getByText("Werte werden geladen …");
    await answer("other", 2);
    expect(result()).toBe("2");
    await choose("article");
    expect(result()).toBe("1");
    expect(read).toHaveBeenCalledTimes(2);
    await update({ entries: [] });
    screen.getByText("Sobald es einen Eintrag gibt, steht hier ein Ergebnis.");
  });

  it("tries again when the values were not loaded", async () => {
    const read = vi
      .fn<Props["read"]>()
      .mockRejectedValueOnce(new Error())
      .mockResolvedValue(EXAMPLE_CONTEXT);
    await show(id("Bestand"), { read });
    screen.getByText("Die Werte dieses Eintrags wurden nicht geladen.");
    await press("Erneut versuchen");
    expect(result()).toBe("8");
  });

  it("is moved through with the keyboard in the list and in the search", async () => {
    const { field, type, text } = await show(null);
    await type("Pre");
    const list = screen.getByRole("listbox", { name: "Vorschläge" });
    expect(within(list).getAllByRole("option")[0]!.textContent).toBe(
      "PreisBetrag",
    );
    const key = (element: Element, name: string) =>
      act(async () => void fireEvent.keyDown(element, { key: name }));
    await key(field, "ArrowUp");
    await key(field, "ArrowDown");
    const active = field.getAttribute("aria-activedescendant");
    expect(document.getElementById(active!)!.textContent).toBe("PreisBetrag");
    await key(field, "Escape");
    expect(screen.queryByRole("listbox", { name: "Vorschläge" })).toBeNull();
    expect(field.hasAttribute("aria-activedescendant")).toBe(false);
    await type("i");
    await key(field, "Tab");
    expect(text()).toBe("Preis");
    await type(" + ");

    const search = screen.getByRole("combobox", {
      name: "Feld oder Funktion suchen",
    });
    fireEvent.change(search, { target: { value: "runden" } });
    await key(search, "Enter");
    expect(text()).toBe("Preis + ROUND()");
    fireEvent.change(search, { target: { value: "" } });
    await key(search, "ArrowDown");
    await key(search, "ArrowDown");
    await key(search, "ArrowDown");
    const chosen = search.getAttribute("aria-activedescendant");
    expect(document.getElementById(chosen!)!.textContent).toBe("BestandZahl");
    await key(search, "Enter");
    expect(text()).toBe("Preis + ROUND(Bestand)");
  });

  it("offers what fits while a composition goes on, but leaves its keys to it", async () => {
    const { editor, type, text } = await show(null);
    vi.spyOn(editor.view, "composing", "get").mockReturnValue(true);
    await type("Pre");
    const list = screen.getByRole("listbox", { name: "Vorschläge" });
    fireEvent.keyDown(editor.view.dom, { key: "Enter", isComposing: true });
    expect(text()).toBe("Pre");
    await act(async () => within(list).getByText("Preis").click());
    expect(text()).toBe("Preis");
  });
});
