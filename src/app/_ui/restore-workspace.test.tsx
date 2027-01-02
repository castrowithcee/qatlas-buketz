// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { remaining } from "./deleted-workspaces";
import { DeletedWorkspaceList } from "./restore-workspace";
import { restoreWorkspaceAction } from "./restore-workspace-actions";
import { renderWithTexts as render } from "../../../tests/intl";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("./restore-workspace-actions", () => ({
  restoreWorkspaceAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const WORKSPACE = {
  id: "w",
  name: "Dach",
  left: { unit: "days" as const, count: 12 },
};
const click = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

it("counts days, and hours on the last one", () => {
  const now = Date.parse("2027-01-01T00:00:00Z");
  const after = (hours: number) =>
    remaining(new Date(now + hours * 3_600_000).toISOString(), now);
  expect(after(30 * 24 - 0.01)).toEqual({ unit: "days", count: 30 });
  expect(after(25)).toEqual({ unit: "days", count: 2 });
  expect(after(24)).toEqual({ unit: "hours", count: 24 });
  expect(after(0.5)).toEqual({ unit: "hours", count: 1 });
});

it("asks, takes it back and opens it", async () => {
  vi.mocked(restoreWorkspaceAction).mockResolvedValue({ status: "restored" });
  const onRestored = vi.fn();
  render(
    <DeletedWorkspaceList workspaces={[WORKSPACE]} onRestored={onRestored} />,
  );
  expect(screen.getByText("noch 12 Tage")).toBeDefined();
  await click("Zurückholen: Dach");
  expect(screen.getByRole("dialog").textContent).toContain(
    "öffentliche Links gelten wieder",
  );
  await click("Zurückholen");
  expect(restoreWorkspaceAction).toHaveBeenCalledWith("w");
  expect(router.push).toHaveBeenCalledWith("/workspaces/w/projekte");
  expect(router.refresh).toHaveBeenCalled();
  expect(onRestored).toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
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
