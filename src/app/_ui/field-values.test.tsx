// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  carriedValues,
  NewFieldValues,
  SavedFieldValues,
} from "./field-values";

// happy-dom has no popovers.
HTMLElement.prototype.hidePopover ??= () => {};
afterEach(cleanup);

const AREAS = "A B C D E F G H I J K".split(" ");

const input = () => screen.getByLabelText<HTMLInputElement>("Werte");
const type = async (text: string) => {
  fireEvent.change(input(), { target: { value: text } });
  fireEvent.keyDown(input(), { key: "Enter" });
  await new Promise((resolve) => setTimeout(resolve));
};
const paste = async (text: string) => {
  fireEvent.paste(input(), { clipboardData: { getData: () => text } });
  await new Promise((resolve) => setTimeout(resolve));
};

function setup() {
  const sent = vi.fn();
  render(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        sent(carriedValues(new FormData(event.currentTarget)));
      }}
    >
      <NewFieldValues />
      <button>Anlegen</button>
    </form>,
  );
  const send = () => {
    fireEvent.click(screen.getByRole("button", { name: "Anlegen" }));
    return sent.mock.lastCall![0] as { name: string; color: string }[];
  };
  return { sent, send };
}

const listed = () =>
  screen
    .queryAllByRole<HTMLInputElement>("textbox", { name: /^Name von/ })
    .map((one) => one.value);

const act = async (value: string, item: string) => {
  const trigger = screen.getByRole("button", {
    name: `Aktionen für ${value}`,
  });
  const menu = document.getElementById(trigger.getAttribute("popovertarget")!)!;
  fireEvent.click(
    within(menu).getByRole("menuitem", { name: item, hidden: true }),
  );
  await new Promise((resolve) => setTimeout(resolve));
};

describe("NewFieldValues", () => {
  it("takes eleven values with the keyboard alone, colored in turn", async () => {
    const { sent, send } = setup();
    for (const area of AREAS) await type(area);
    expect(listed()).toEqual(AREAS);
    expect(input().value).toBe("");
    expect(sent).not.toHaveBeenCalled();
    const values = send();
    expect(values.map(({ name }) => name)).toEqual(AREAS);
    expect(values.slice(0, 3).map(({ color }) => color)).toEqual([
      "red",
      "orange",
      "yellow",
    ]);
    // The palette starts anew after its last color.
    expect(values[8]!.color).toBe("red");
  });

  it("splits pasted lines, leaves out blank ones and says which are there", async () => {
    setup();
    await type("Ost");
    await paste("Nord\r\n\n  \nSüd\nost\nNORD");
    expect(listed()).toEqual(["Ost", "Nord", "Süd"]);
    expect(screen.getByText("„ost“, „NORD“ gibt es schon.")).toBeTruthy();
    await type("   ");
    expect(listed()).toHaveLength(3);
  });

  it("carries what is typed and not confirmed", async () => {
    const { send } = setup();
    await type("Ost");
    fireEvent.change(input(), { target: { value: "West" } });
    expect(send().map(({ name }) => name)).toEqual(["Ost", "West"]);
    fireEvent.change(input(), { target: { value: "ost" } });
    expect(send().map(({ name }) => name)).toEqual(["Ost"]);
  });

  it("orders and removes by the menu", async () => {
    const { send } = setup();
    await paste("A\nB\nC");
    await act("C", "Nach oben");
    expect(listed()).toEqual(["A", "C", "B"]);
    await act("A", "Nach unten");
    expect(listed()).toEqual(["C", "A", "B"]);
    await act("A", "Entfernen");
    expect(send().map(({ name }) => name)).toEqual(["C", "B"]);
    expect(document.activeElement).toBe(input());
  });
});

describe("SavedFieldValues", () => {
  it("sends every change at once with its version", async () => {
    const change = vi.fn().mockResolvedValue(undefined);
    render(
      <SavedFieldValues
        label="Werte"
        values={["a", "b"].map((id) => ({
          id,
          name: id,
          color: "gray",
          icon: null,
          active: true,
          version: 3,
        }))}
        change={change}
      />,
    );
    const sent = () => Object.fromEntries(change.mock.lastCall![0] as FormData);
    const name = screen.getByRole("textbox", { name: "Name von a" });
    fireEvent.change(name, { target: { value: "neu" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(sent()).toEqual({ optionId: "a", version: "3", name: "neu" });
    await act("b", "Nach oben");
    expect(sent()).toEqual({ optionId: "b", version: "3", after: "" });
    await act("a", "Entfernen");
    expect(sent()).toEqual({ optionId: "a", version: "3", active: "false" });
  });

  it("keeps every value that was refused, whatever is typed meanwhile", async () => {
    const create =
      vi.fn<(form: FormData) => Promise<{ message: string } | void>>();
    create.mockResolvedValue({ message: "Gerade nicht." });
    render(<SavedFieldValues label="Werte" values={[]} create={create} />);
    await type("Ost");
    expect(input().value).toBe("Ost");
    await paste("West\nNord");
    expect(
      screen.getByText("Nicht hinzugefügt: „OstWest“, „Nord“"),
    ).toBeTruthy();
    await type("Süd");
    fireEvent.change(input(), { target: { value: "Mitte" } });
    create.mockClear();
    create.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await new Promise((resolve) => setTimeout(resolve));
    expect(create.mock.calls.map(([form]) => form.get("name"))).toEqual([
      "OstWest",
      "Nord",
    ]);
    expect(input().value).toBe("Mitte");
    expect(screen.queryByText(/^Nicht hinzugefügt/)).toBeNull();
  });
});
