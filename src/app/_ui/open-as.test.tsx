// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OpenAsProvider, OpenAsSetting, useOpenAs } from "./open-as";

vi.mock("next/navigation", () => ({
  usePathname: () => "/konto/darstellung",
  useRouter: () => ({}),
}));
afterEach(cleanup);

function Shown() {
  return <output>{useOpenAs().openAs}</output>;
}

it("saves the choice and applies it at once", () => {
  const save = vi.fn(async () => true);
  render(
    <OpenAsProvider initial="side" save={save}>
      <OpenAsSetting />
      <Shown />
    </OpenAsProvider>,
  );
  const radio = (name: string) =>
    screen.getByRole<HTMLInputElement>("radio", { name });
  expect(radio("Seitenleiste").checked).toBe(true);
  fireEvent.click(radio("Pop-up"));
  expect(save).toHaveBeenCalledWith("popup");
  expect(radio("Pop-up").checked).toBe(true);
  expect(screen.getByRole("status").textContent).toBe("popup");
});
