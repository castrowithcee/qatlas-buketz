// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { changeAllowedNetworksAction } from "./actions";
import { NetworksForm } from "./networks-form";

vi.mock("./actions", () => ({ changeAllowedNetworksAction: vi.fn() }));

afterEach(cleanup);

it("keeps what was entered after a refusal and names it at the field", async () => {
  vi.mocked(changeAllowedNetworksAction).mockResolvedValue({
    tone: "error",
    message: "Zeile 2: „nein“ ist kein Netz.",
    entered: { networks: "10.0.0.0/8\nnein", version: "1" },
  });
  const form = (version: string) => (
    <NetworksForm networks="10.0.0.0/8" version={version} />
  );
  const { rerender, container } = render(form("1"));
  const field = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: /Erlaubte private Netze/,
    });
  fireEvent.input(field(), { target: { value: "10.0.0.0/8\nnein" } });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Speichern" })),
  );
  rerender(form("2"));

  expect(field().value).toBe("10.0.0.0/8\nnein");
  expect(field().getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("Zeile 2");
  expect(
    container.querySelector<HTMLInputElement>('input[name="version"]')!.value,
  ).toBe("1");
});
