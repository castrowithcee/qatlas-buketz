// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { act, useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepInput } from "./keep-input";

afterEach(cleanup);

function Field({ kind: Kind }: { kind: "input" | "textarea" }) {
  const [value, setValue] = useState("");
  const [, setRound] = useState(0);
  return (
    <>
      <Kind
        aria-label="Name"
        value={value}
        onChange={({ target }: { target: { value: string } }) =>
          setValue(target.value)
        }
      />
      <output>{value}</output>
      <button onClick={() => flushSync(() => setRound((round) => round + 1))}>
        Neu zeichnen
      </button>
    </>
  );
}

function Choice() {
  const [value, setValue] = useState("a");
  const [, setRound] = useState(0);
  return (
    <>
      {/* eslint-disable-next-line no-restricted-syntax -- what the browser does with it is what counts */}
      <select
        aria-label="Art"
        value={value}
        onChange={({ target }) => setValue(target.value)}
      >
        <option>a</option>
        <option>b</option>
      </select>
      <output>{value}</output>
      <button onClick={() => flushSync(() => setRound((round) => round + 1))}>
        Neu zeichnen
      </button>
    </>
  );
}

/** The listeners in their order, with a new drawing between them, where the promises run. */
function listen() {
  const register = vi.fn();
  keepInput({ addEventListener: register } as unknown as Window);
  const [first, second] = register.mock.calls.map(
    ([, listener]) => listener as (event: Event) => void,
  );
  const steps = [first!, () => screen.getByRole("button").click(), second!];
  for (const step of steps) window.addEventListener("input", step, true);
  return () => {
    for (const step of steps) window.removeEventListener("input", step, true);
  };
}

describe("a field that is drawn anew while something is entered", () => {
  it.each(["input", "textarea"] as const)("keeps it in: %s", (kind) => {
    const stop = listen();
    render(<Field kind={kind} />);
    const field = screen.getByLabelText<HTMLInputElement>("Name");
    const enter = (text: string, at: number) => {
      // As the browser does it, past the setter of React.
      Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(field),
        "value",
      )!.set!.call(field, text);
      field.setSelectionRange(at, at);
      act(() => {
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    enter("Regl", 4);
    enter("Regal", 4);

    stop();
    expect(field.value).toBe("Regal");
    expect(field.selectionStart).toBe(4);
    expect(screen.getByRole("status").textContent).toBe("Regal");
    // Whoever draws the field later still gets through.
    field.value = "";
    expect(field.value).toBe("");
  });

  it("holds no field for good when another input comes in between", () => {
    const register = vi.fn();
    keepInput({ addEventListener: register } as unknown as Window);
    const [first] = register.mock.calls.map(
      ([, listener]) => listener as (event: { target: Element }) => void,
    );
    render(<Field kind="input" />);
    const field = screen.getByLabelText<HTMLInputElement>("Name");
    first!({ target: field });
    first!({ target: document.body });
    field.value = "later";
    expect(field.value).toBe("later");
  });

  it("keeps the choice of a select", () => {
    const stop = listen();
    render(<Choice />);
    const field = screen.getByLabelText<HTMLSelectElement>("Art");
    field.value = "b";
    act(() => {
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
    });
    stop();
    expect(screen.getByRole("status").textContent).toBe("b");
  });
});
