// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { remainingText } from "./deleted-workspaces";
import { DeletedWorkspaceList } from "./restore-workspace";
import { restoreWorkspaceAction } from "./restore-workspace-actions";

vi.mock("./restore-workspace-actions", () => ({
  restoreWorkspaceAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const WORKSPACE = { id: "w", name: "Dach", left: "noch 12 Tage" };
const click = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

it("counts days, and hours on the last one", () => {
  const now = Date.parse("2027-01-01T00:00:00Z");
  const after = (hours: number) =>
    remainingText(new Date(now + hours * 3_600_000).toISOString(), now);
  expect(after(30 * 24 - 0.01)).toBe("noch 30 Tage");
  expect(after(25)).toBe("noch 2 Tage");
  expect(after(24)).toBe("noch 24 Stunden");
  expect(after(0.5)).toBe("noch 1 Stunde");
});

it("asks, takes it back and loads the workspace anew", async () => {
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
  vi.mocked(restoreWorkspaceAction).mockResolvedValue({ status: "restored" });
  render(<DeletedWorkspaceList workspaces={[WORKSPACE]} />);
  expect(screen.getByText("noch 12 Tage")).toBeDefined();
  await click("Zurückholen: Dach");
  expect(screen.getByRole("dialog").textContent).toContain(
    "öffentliche Links gelten wieder",
  );
  await click("Zurückholen");
  expect(restoreWorkspaceAction).toHaveBeenCalledWith("w");
  expect(assign).toHaveBeenCalledWith("/workspaces/w/projekte");
});

it("keeps saying why when the list loses the workspace", async () => {
  vi.mocked(restoreWorkspaceAction).mockResolvedValue({
    status: "refused",
    message: "Die Frist ist vorbei.",
    gone: true,
  });
  const view = render(<DeletedWorkspaceList workspaces={[WORKSPACE]} />);
  await click("Zurückholen: Dach");
  await click("Zurückholen");
  view.rerender(<DeletedWorkspaceList workspaces={[]} />);
  expect(screen.getByRole("alert").textContent).toContain(
    "Die Frist ist vorbei.",
  );
  expect(screen.queryByRole("button", { name: "Zurückholen" })).toBeNull();
});
