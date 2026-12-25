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

describe("a field that is drawn anew while something is entered", () => {
  it.each(["input", "textarea"] as const)("keeps it in: %s", (kind) => {
    const register = vi.fn();
    keepInput({ addEventListener: register } as unknown as Window);
    const [first, second] = register.mock.calls.map(
      ([, listener]) => listener as (event: Event) => void,
    );
    const steps = [first!, () => screen.getByRole("button").click(), second!];
    render(<Field kind={kind} />);
    const field = screen.getByLabelText<HTMLInputElement>("Name");
    for (const step of steps) window.addEventListener("input", step, true);

    // As the browser does it, past the setter of React.
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value",
    )!.set!.call(field, "Regal");
    act(() => {
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });

    for (const step of steps) window.removeEventListener("input", step, true);
    expect(field.value).toBe("Regal");
    expect(screen.getByRole("status").textContent).toBe("Regal");
  });
});
