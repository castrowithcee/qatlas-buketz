// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConnectAssistant } from "./connect-assistant";

afterEach(cleanup);

it("shows and copies the address and the command with a placeholder for the token", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(<ConnectAssistant origin="https://buketz.test" />);
  const command =
    'claude mcp add --transport http buketz https://buketz.test/mcp --header "Authorization: Bearer <Token>"';
  expect(screen.getByText("https://buketz.test/mcp")).toBeTruthy();
  expect(screen.getByText(command)).toBeTruthy();
  for (const [button, copied] of [
    ["Adresse kopieren", "https://buketz.test/mcp"],
    ["Befehl kopieren", command],
  ] as const) {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: button }));
    });
    expect(writeText).toHaveBeenLastCalledWith(copied);
  }
  expect(screen.getByText("Befehl kopiert.")).toBeTruthy();
  vi.unstubAllGlobals();
});
