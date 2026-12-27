// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StorageView } from "./storage-view";

afterEach(cleanup);

const show = (freeBytes: number | null) =>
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
});
