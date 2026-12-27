// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StorageLimit } from "@/lib/workspaces/storage-limit";
import { StorageView } from "./storage-view";

vi.mock("./actions", () => ({ setStorageLimitAction: vi.fn() }));

afterEach(cleanup);

const show = (freeBytes: number | null, limits: StorageLimit[] = []) =>
  render(
    <StorageView
      storage={{
        calculatedAt: null,
        totalBytes: 1024,
        previewBytes: 0,
        freeBytes,
        workspaces: [{ id: "w", name: "<b>Werk</b>", bytes: null }],
      }}
      deleted={new Set(["w"])}
      limits={limits}
      timeZone="UTC"
    />,
  );

describe("the storage of the instance", () => {
  it("tells what is used and free, with a bar", () => {
    show(3072);
    expect(screen.getByRole("heading", { name: "1 KB belegt, 3 KB frei" }));
    const meter = screen.getByRole("meter", { name: "Belegung" });
    expect(meter.getAttribute("aria-valuenow")).toBe("25");
    expect(screen.getByRole("rowheader", { name: /<b>Werk<\/b>\s*Gelöscht/ }));
    expect(screen.getByText("Bilder der Link-Vorschauen"));
  });

  it("has no bar without the free space", () => {
    show(null);
    expect(screen.getByRole("heading", { name: "1 KB belegt" }));
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("has no choice of a limit for a deleted workspace or the previews", () => {
    show(null, [{ workspaceId: "w", maxBytes: 1024 ** 3, version: 1 }]);
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
