// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PersonalExport } from "@/lib/export";
import { ExportView } from "./export-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("./actions", () => ({
  startExportAction: vi.fn(),
  discardExportAction: vi.fn(),
}));

afterEach(cleanup);

const pending: PersonalExport = {
  status: "pending",
  createdAt: "2026-01-02T09:00:00Z",
  finishedAt: null,
  expiresAt: null,
  size: null,
};
const buttons = () =>
  screen.queryAllByRole("button").map((button) => button.textContent);
const show = (found: PersonalExport | null) =>
  render(<ExportView workspaceId="w" found={found} />);

it("offers to make one when there is none", () => {
  show(null);
  expect(screen.getByRole("status").textContent).toContain("Noch kein Export");
  expect(buttons()).toEqual(["Export erstellen"]);
  expect(screen.queryByRole("link")).toBeNull();
});

it("lets a running one only be cancelled", () => {
  show(pending);
  expect(screen.getByRole("status").textContent).toContain("wird erstellt");
  expect(buttons()).toEqual(["Abbrechen"]);
});

it("offers a ready one for download with size and end", () => {
  const { container } = show({
    ...pending,
    status: "ready",
    finishedAt: "2026-01-02T09:05:00Z",
    expiresAt: "2026-01-03T09:05:00Z",
    size: 2048,
  });
  expect(container.textContent).toContain("2 KB, abrufbar bis 3. Januar 2026");
  expect(
    screen.getByRole("link", { name: "Herunterladen" }).getAttribute("href"),
  ).toBe("/api/v1/workspaces/w/personal-area/export/content");
  expect(buttons()).toEqual(["Neu erstellen", "Löschen"]);
});

it("announces a failure in the same place and offers another try", () => {
  const { rerender } = show(pending);
  const status = screen.getByRole("status");
  rerender(
    <ExportView workspaceId="w" found={{ ...pending, status: "failed" }} />,
  );
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toContain("fehlgeschlagen");
  expect(buttons()).toEqual(["Erneut versuchen", "Löschen"]);
});

it("keeps the focus when the button that had it goes", () => {
  const { rerender } = show(null);
  screen.getByRole("button").focus();
  rerender(<ExportView workspaceId="w" found={pending} />);
  expect(document.activeElement?.textContent).toContain("wird erstellt");
});
