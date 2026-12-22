// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddFieldForm, BindingForm, ValueForm } from "./forms";

const server = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("./actions", () => ({
  addFieldAction: server.save,
  changeBindingAction: server.save,
  orderFieldAction: server.save,
  saveValueAction: server.save,
}));
afterEach(() => {
  cleanup();
  server.save.mockReset();
});

const named = <T extends Element = HTMLInputElement>(
  root: Element,
  name: string,
) => root.querySelector<T & Element>(`[name="${name}"]`)!;
const boxes = (root: Element) =>
  [...root.querySelectorAll<HTMLInputElement>('input[name="value"]')].map(
    (box) => box.checked,
  );

/** Sends the form; the answer arrives after `refresh` has shown the new state. */
async function send(root: Element, answer: unknown, refresh: () => void) {
  let arrive!: (value: unknown) => void;
  server.save.mockReturnValueOnce(new Promise((done) => (arrive = done)));
  await act(async () =>
    fireEvent.click(root.querySelector('button[type="submit"]')!),
  );
  await act(async () => {
    refresh();
    arrive(answer);
  });
}

describe("ValueForm", () => {
  const form = (version: number, value: string) => (
    <ValueForm
      projectId="p"
      fieldId="f"
      version={version}
      name="Feld"
      value={value}
      type="text"
      options={[]}
      people={[]}
    />
  );

  it("follows the current state until something is entered", async () => {
    const view = render(form(1, "alt"));
    const input = named<HTMLTextAreaElement>(view.container, "value");
    view.rerender(form(2, "neu"));
    expect(input.value).toBe("neu");
    expect(named(view.container, "version").value).toBe("2");

    fireEvent.change(input, { target: { value: "meins" } });
    view.rerender(form(3, "fremd"));
    expect(input.value).toBe("meins");
    expect(named(view.container, "version").value).toBe("2");
  });

  it("keeps a refused input and sends it on the current state next", async () => {
    const view = render(form(1, "alt"));
    fireEvent.change(named(view.container, "value"), {
      target: { value: "meins" },
    });
    await send(
      view.container,
      {
        tone: "error",
        message: "Konflikt",
        attempt: 1,
        entered: { value: ["meins"] },
      },
      () => view.rerender(form(2, "fremd")),
    );
    expect(named<HTMLTextAreaElement>(view.container, "value").value).toBe(
      "meins",
    );
    expect(named(view.container, "version").value).toBe("2");
  });
});

describe("BindingForm", () => {
  const form = (version: number, required: boolean, value: string[]) => (
    <BindingForm
      projectId="p"
      bindingId="b"
      version={version}
      name="Feld"
      required={required}
      defaultValue={value}
      type="multi_select"
      options={[
        { id: "a", name: "A" },
        { id: "b", name: "B" },
      ]}
      people={[]}
    />
  );

  it("keeps several chosen options and its basis", () => {
    const view = render(form(1, false, ["a"]));
    view.rerender(form(2, false, ["b"]));
    expect(boxes(view.container)).toEqual([false, true]);

    fireEvent.click(view.container.querySelector('[value="a"]')!);
    view.rerender(form(3, true, []));
    expect(boxes(view.container)).toEqual([true, true]);
    expect(named(view.container, "required").checked).toBe(false);
    expect(named(view.container, "version").value).toBe("2");
    expect(named(view.container, "base").value).toBe('["b"]');
  });

  it("follows the current state in what was not changed after a refusal", async () => {
    const view = render(form(1, false, ["a"]));
    fireEvent.click(view.container.querySelector('[value="b"]')!);
    await send(
      view.container,
      {
        tone: "error",
        message: "Konflikt",
        attempt: 1,
        entered: { value: ["a", "b"] },
      },
      () => view.rerender(form(2, true, [])),
    );
    expect(boxes(view.container)).toEqual([true, true]);
    expect(named(view.container, "required").checked).toBe(true);
    expect(named(view.container, "version").value).toBe("2");
    expect(named(view.container, "base").value).toBe("[]");
  });
});

describe("AddFieldForm", () => {
  it("does not move a made choice to another field", () => {
    const form = (ids: string[]) => (
      <AddFieldForm
        projectId="p"
        target="task"
        fields={ids.map((id) => ({ id, name: id }))}
      />
    );
    const view = render(form(["a", "b"]));
    const select = named<HTMLSelectElement>(view.container, "fieldId");
    fireEvent.change(select, { target: { value: "b" } });
    view.rerender(form(["a"]));
    expect(select.value).toBe("b");
  });
});
