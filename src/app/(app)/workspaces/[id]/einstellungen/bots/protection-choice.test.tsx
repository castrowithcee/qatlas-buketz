// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ProtectionChoice } from "./protection-choice";

afterEach(cleanup);

const choose = vi.fn<ComponentProps<typeof ProtectionChoice>["choose"]>();
const radio = (name: RegExp) =>
  screen.getByRole<HTMLInputElement>("radio", { name });

it("offers Turnstile once there are keys, and saves the choice at once", async () => {
  const { rerender } = render(
    <ProtectionChoice
      {...{ protection: "altcha", hasKeys: false, version: 3, choose }}
    />,
  );
  expect(radio(/^Qatlas One/).checked).toBe(true);
  expect(radio(/^Cloudflare/).disabled).toBe(true);
  expect(screen.getByText(/zuerst die Schlüssel hinterlegen/)).toBeTruthy();
  rerender(
    <ProtectionChoice
      {...{ protection: "altcha", hasKeys: true, version: 4, choose }}
    />,
  );
  choose.mockResolvedValueOnce({ tone: "error", message: "Nein." });
  await act(async () => fireEvent.click(radio(/^Cloudflare/)));
  expect(choose).toHaveBeenCalledExactlyOnceWith("turnstile", 4);
  expect(screen.getByRole("alert").textContent).toBe("Nein.");
  // As it is stored.
  expect(radio(/^Qatlas One/).checked).toBe(true);
});
