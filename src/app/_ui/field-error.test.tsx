// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Select } from "./choice";
import { Field, TextArea } from "./form";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const input = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });
const form = () => screen.getByRole<HTMLFormElement>("form");
function report() {
  vi.useFakeTimers();
  act(() => {
    form().reportValidity();
    vi.runAllTimers();
  });
}
const type = (field: HTMLInputElement, value: string) =>
  fireEvent.input(field, { target: { value } });
const describedBy = (field: HTMLElement) =>
  field
    .getAttribute("aria-describedby")!
    .split(" ")
    .map((id) => document.getElementById(id)!.textContent);

describe("what the browser refuses", () => {
  it("is said at the field, tied to it, and goes once the value fits", () => {
    render(
      <form aria-label="form">
        <Field label="Name" required aria-describedby="hint" />
        <p id="hint">Hinweis</p>
      </form>,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    report();
    expect(screen.getByRole("alert").textContent).toBe("Bitte ausfüllen");
    expect(input("Name").getAttribute("aria-invalid")).toBe("true");
    expect(describedBy(input("Name"))).toEqual(["Hinweis", "Bitte ausfüllen"]);
    type(input("Name"), "Ada");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input("Name").hasAttribute("aria-invalid")).toBe(false);
    expect(input("Name").getAttribute("aria-describedby")).toBe("hint");
  });

  it.each([
    [{ type: "email" }, "a@", "Das ist keine E-Mail-Adresse"],
    [
      { type: "url" },
      "nirgends",
      "Das ist keine Internetadresse, zum Beispiel https://example.org",
    ],
    [{ type: "number", min: 2 }, "1", "Mindestens 2"],
    [{ type: "number", max: 1000 }, "1001", "Höchstens 1.000"],
    [{ pattern: "[0-9]+" }, "a", "Diese Angabe passt nicht"],
  ])("has words of its own for %o", (props, value, text) => {
    render(
      <form aria-label="form">
        <Field label="Wert" {...props} defaultValue={value} />
      </form>,
    );
    report();
    expect(screen.getByRole("alert").textContent).toBe(text);
  });

  it("leads to the first field of the page, also with a list after it", () => {
    render(
      <form aria-label="form">
        <Field label="Name" required />
        <Select
          label="Ort"
          options={[{ id: "a", name: "A" }]}
          empty="Keiner"
          required
        />
        <TextArea label="Text" required />
      </form>,
    );
    report();
    expect(screen.getAllByRole("alert")).toHaveLength(3);
    expect(document.activeElement).toBe(input("Name"));
    type(input("Name"), "Ada");
    report();
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", { name: "Ort" }),
    );
  });

  it("is gone after a reset", async () => {
    render(
      <form aria-label="form">
        <Field label="Name" required />
      </form>,
    );
    report();
    await act(async () => form().reset());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not call the focus back to a form that was left", () => {
    render(
      <>
        <form aria-label="form">
          <Field label="Name" required />
        </form>
        <button>Woanders</button>
      </>,
    );
    screen.getByRole("button").focus();
    vi.useFakeTimers();
    act(() => {
      form().checkValidity();
      vi.runAllTimers();
    });
    expect(document.activeElement).toBe(screen.getByRole("button"));
  });
});
