// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { extendFormerAreaAction } from "@/app/_ui/inspection/actions";
import { FormerAreas } from "./former-areas";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/_ui/inspection/actions", () => ({
  approversAction: vi.fn(),
  startInspectionAction: vi.fn(),
  extendFormerAreaAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

type Area = ComponentProps<typeof FormerAreas>["areas"][number];
const area = (areaId: string, more: Partial<Area> = {}): Area => ({
  areaId,
  member: { id: areaId, name: "Gelöschtes Konto" },
  leftAt: "2026-12-01T10:00:00Z",
  deletesAt: "2026-12-31T10:00:00Z",
  isDeleting: false,
  ...more,
});
const list = (areas: Area[]) =>
  render(
    <FormerAreas
      workspaceId="w"
      areas={areas}
      opening={null}
      timeZone="Europe/Berlin"
    />,
  );
const press = (name: string, role = "button") =>
  act(async () => void fireEvent.click(screen.getByRole(role, { name })));

describe("the areas of those who have left", () => {
  it("show the dates and nothing to do while one is deleted", () => {
    list([area("a", { isDeleting: true })]);
    expect(screen.getByRole("listitem").textContent).toContain(
      "Ausgeschieden am 01.12.2026. Wird am 31.12.2026 gelöscht.",
    );
    expect(screen.getByText("Wird gelöscht")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("show the new day before one is extended", async () => {
    vi.mocked(extendFormerAreaAction).mockResolvedValue({
      tone: "info",
      message: "Frist verlängert.",
    });
    list([area("a")]);
    await press("Verlängern: Gelöschtes Konto (ausgeschieden am 01.12.2026)");
    expect(screen.getByRole("dialog").textContent).toContain("30.01.2027");
    await press("7 Tage", "radio");
    expect(screen.getByRole("dialog").textContent).toContain("07.01.2027");
    await act(async () => {
      fireEvent.submit(document.querySelector("dialog form")!);
    });
    expect(extendFormerAreaAction).toHaveBeenCalledWith("w", "a", 7);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Frist verlängert.")).toBeTruthy();
  });
});
